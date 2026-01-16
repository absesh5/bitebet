import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabaseClient";

export default function BiteBet() {
  const [step, setStep] = useState("setup"); // setup | guess | results
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Game
  const [gameId, setGameId] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [actualCalories, setActualCalories] = useState("");
  const [actualProtein, setActualProtein] = useState("");
  const [hostFile, setHostFile] = useState(null);

  // Player
  const [playerName, setPlayerName] = useState("");
  const [calGuess, setCalGuess] = useState("");
  const [proteinGuess, setProteinGuess] = useState("");

  // Shared leaderboard (best per name)
  const [leaderboard, setLeaderboard] = useState([]);

  // Copy feedback
  const [copyStatus, setCopyStatus] = useState("");

  // If opened via shared link: ?game=<uuid>
  useEffect(() => {
    const url = new URL(window.location.href);
    const g = url.searchParams.get("game");
    if (g) loadGame(g);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shareLink = useMemo(() => {
    if (!gameId) return "";
    const url = new URL(window.location.href);
    url.searchParams.set("game", gameId);
    return url.toString();
  }, [gameId]);

  async function copyToClipboard(text) {
    // Try modern Clipboard API first
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      throw new Error("Clipboard API not available");
    } catch {
      // Fallback: hidden textarea + execCommand
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }
  }

  function flashCopyStatus(msg, ms = 2500) {
    setCopyStatus(msg);
    window.setTimeout(() => setCopyStatus(""), ms);
  }

  async function loadGame(id) {
    setBusy(true);
    setError("");
    try {
      const { data, error } = await supabase
        .from("games")
        .select("*")
        .eq("id", id)
        .single();
      if (error) throw error;

      setGameId(data.id);
      setActualCalories(String(data.actual_calories));
      setActualProtein(String(data.actual_protein));

      const { data: pub } = supabase.storage
        .from("meal-images")
        .getPublicUrl(data.image_path);

      setImageUrl(pub.publicUrl);
      setStep("guess");

      await loadLeaderboard(data.id);
    } catch (e) {
      setError(e.message || String(e));
      setStep("setup");
    } finally {
      setBusy(false);
    }
  }

  async function loadLeaderboard(id) {
    // Read guesses for this game; keep best per name client-side
    const { data, error } = await supabase
      .from("guesses")
      .select("player_name, score, created_at")
      .eq("game_id", id)
      .order("score", { ascending: false })
      .limit(500);

    if (error) return;

    const bestMap = new Map();
    for (const row of data || []) {
      const key = (row.player_name || "").trim().toLowerCase();
      if (!key) continue;
      const existing = bestMap.get(key);
      if (!existing || row.score > existing.score) bestMap.set(key, row);
    }

    const best = Array.from(bestMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);

    setLeaderboard(best);
  }

  function handleHostFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) return alert("Upload an image file.");

    setHostFile(file);
    setImageUrl(URL.createObjectURL(file)); // local preview
  }

  async function createRoom() {
    const cal = Number(actualCalories);
    const pro = Number(actualProtein);

    if (!hostFile) return alert("Upload a photo first.");
    if (!Number.isFinite(cal) || cal <= 0) return alert("Enter valid ACTUAL calories.");
    if (!Number.isFinite(pro) || pro <= 0) return alert("Enter valid ACTUAL protein.");

    setBusy(true);
    setError("");

    try {
      // 1) Upload image
      const ext = hostFile.name.split(".").pop() || "jpg";
      const filename = `${crypto.randomUUID ? crypto.randomUUID() : Date.now()}.${ext}`;
      const path = `games/${filename}`;

      const { error: upErr } = await supabase.storage
        .from("meal-images")
        .upload(path, hostFile, { upsert: false });

      if (upErr) throw upErr;

      // 2) Insert game
      const { data: game, error: gErr } = await supabase
        .from("games")
        .insert({
          title: "BiteBet",
          image_path: path,
          actual_calories: cal,
          actual_protein: pro,
        })
        .select()
        .single();

      if (gErr) throw gErr;

      // 3) Update state + URL
      setGameId(game.id);

      const { data: pub } = supabase.storage.from("meal-images").getPublicUrl(path);
      setImageUrl(pub.publicUrl);

      const url = new URL(window.location.href);
      url.searchParams.set("game", game.id);
      window.history.pushState({}, "", url.toString());

      setStep("guess");
      await loadLeaderboard(game.id);

      // 4) Auto-copy link
      const ok = await copyToClipboard(url.toString());
      flashCopyStatus(ok ? "Copied link!" : "Couldn’t auto-copy — copy manually below.");
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitGuess() {
    if (!gameId) return alert("Missing gameId (use shared link or create a room).");

    const name = playerName.trim();
    const cal = Number(calGuess);
    const pro = Number(proteinGuess);
    const actCal = Number(actualCalories);
    const actPro = Number(actualProtein);

    if (!name) return alert("Enter your name.");
    if (!Number.isFinite(cal) || cal <= 0) return alert("Enter valid calories guess.");
    if (!Number.isFinite(pro) || pro <= 0) return alert("Enter valid protein guess.");

    const total = scoreMetric(cal, actCal).score + scoreMetric(pro, actPro).score;

    setBusy(true);
    setError("");

    try {
      const { error: insErr } = await supabase.from("guesses").insert({
        game_id: gameId,
        player_name: name,
        guess_calories: cal,
        guess_protein: pro,
        score: total,
      });
      if (insErr) throw insErr;

      setStep("results");
      await loadLeaderboard(gameId);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  function newRoom() {
    setStep("setup");
    setGameId("");
    setHostFile(null);
    setImageUrl("");
    setActualCalories("");
    setActualProtein("");
    setPlayerName("");
    setCalGuess("");
    setProteinGuess("");
    setLeaderboard([]);
    setError("");
    setCopyStatus("");

    const url = new URL(window.location.href);
    url.searchParams.delete("game");
    window.history.pushState({}, "", url.toString());
  }

  return (
    <div style={pageStyle}>
      <div style={layoutStyle}>
        {/* Main card */}
        <div style={cardStyle}>
          <h1 style={titleStyle}>🍽 BiteBet</h1>
          <p style={subtitleStyle}>Shared rooms + shared leaderboard (Supabase)</p>

          {error && (
            <div style={errStyle}>
              <b>Error:</b> {error}
            </div>
          )}
          {busy && <div style={{ marginBottom: 10, color: "#cbd5e1" }}>Working…</div>}

          {imageUrl && (
            <img
              src={imageUrl}
              alt="Meal"
              style={{ width: "100%", borderRadius: 14, marginBottom: 14 }}
            />
          )}

          {step === "setup" && (
            <>
              <div style={sectionTitle}>Host setup</div>

              <label style={uploadStyle}>
                Upload meal photo
                <input
                  type="file"
                  accept="image/*"
                  onChange={handleHostFile}
                  style={{ display: "none" }}
                />
              </label>

              <input
                type="number"
                placeholder="Actual calories (host)"
                value={actualCalories}
                onChange={(e) => setActualCalories(e.target.value)}
                style={inputStyle}
              />
              <input
                type="number"
                placeholder="Actual protein grams (host)"
                value={actualProtein}
                onChange={(e) => setActualProtein(e.target.value)}
                style={inputStyle}
              />

              <button style={primaryBtn} onClick={createRoom} disabled={busy}>
                Create Room + Copy Link →
              </button>

              {copyStatus && <div style={copyOkStyle}>{copyStatus}</div>}
            </>
          )}

          {step === "guess" && (
            <>
              <div style={sectionTitle}>Make your guess</div>

              {shareLink && (
                <div style={shareBox}>
                  <div style={{ fontWeight: 900, marginBottom: 6, color: "#0b1c2d" }}>
                    Share link
                  </div>

                  <input
                    id="shareLinkInput"
                    value={shareLink}
                    readOnly
                    style={shareInput}
                    onFocus={(e) => e.target.select()}
                  />

                  <button
                    style={ghostBtn}
                    onClick={async () => {
                      const ok = await copyToClipboard(shareLink);
                      flashCopyStatus(ok ? "Copied link!" : "Copy failed — click box and press Ctrl+C.");
                    }}
                  >
                    Copy Link
                  </button>

                  {copyStatus && <div style={copyOkStyle}>{copyStatus}</div>}
                </div>
              )}

              <input
                placeholder="Your name"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                style={inputStyle}
              />
              <input
                type="number"
                placeholder="Guess calories"
                value={calGuess}
                onChange={(e) => setCalGuess(e.target.value)}
                style={inputStyle}
              />
              <input
                type="number"
                placeholder="Guess protein (g)"
                value={proteinGuess}
                onChange={(e) => setProteinGuess(e.target.value)}
                style={inputStyle}
              />

              <button style={primaryBtn} onClick={submitGuess} disabled={busy}>
                Submit Guess
              </button>

              <button style={dangerBtn} onClick={newRoom} disabled={busy}>
                New Room
              </button>
            </>
          )}

          {step === "results" && (
            <>
              <div style={sectionTitle}>Submitted ✅</div>
              <p style={{ color: "#e2e8f0" }}>
                Your guess is saved. Leaderboard is shared across everyone.
              </p>

              <button
                style={primaryBtn}
                onClick={async () => {
                  if (gameId) await loadLeaderboard(gameId);
                }}
                disabled={!gameId || busy}
              >
                Refresh Leaderboard
              </button>

              <button style={ghostBtn} onClick={() => setStep("guess")} disabled={busy}>
                Back to Guess
              </button>
            </>
          )}
        </div>

        {/* Leaderboard card */}
        <div style={lbCardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <h2 style={{ margin: 0, color: "#0b1c2d" }}>🏆 Leaderboard</h2>
            <button
              style={smallBtn}
              onClick={() => gameId && loadLeaderboard(gameId)}
              disabled={!gameId || busy}
            >
              Refresh
            </button>
          </div>

          {!gameId ? (
            <p style={{ color: "#334155", marginTop: 10 }}>
              Create a room or open a shared link to see guesses here.
            </p>
          ) : leaderboard.length === 0 ? (
            <p style={{ color: "#334155", marginTop: 10 }}>
              No guesses yet. Share the link and have friends submit guesses.
            </p>
          ) : (
            <ol style={{ paddingLeft: 18, marginTop: 12 }}>
              {leaderboard.map((e, idx) => (
                <li key={idx} style={{ marginBottom: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <strong style={{ color: "#0b1c2d" }}>{e.player_name}</strong>
                    <span style={{ fontWeight: 900, color: "#0b1c2d" }}>{e.score}</span>
                  </div>
                  <div style={{ fontSize: 12, color: "#475569" }}>
                    {new Date(e.created_at).toLocaleString()}
                  </div>
                </li>
              ))}
            </ol>
          )}

          <p style={{ fontSize: 12, color: "#475569", marginTop: 12 }}>
            Best score per name is computed from guesses.
          </p>
        </div>
      </div>
    </div>
  );
}

function scoreMetric(guess, actual) {
  const diffPct = actual > 0 ? Math.abs(guess - actual) / actual : 1;
  if (diffPct <= 0.1) return { score: 50 };
  if (diffPct <= 0.25) return { score: 25 };
  return { score: 0 };
}

/* Styles */
const pageStyle = {
  minHeight: "100vh",
  background: "#0b1c2d", // navy
  padding: 20,
  fontFamily: "system-ui, -apple-system, sans-serif",
};

const layoutStyle = {
  maxWidth: 980,
  margin: "0 auto",
  display: "grid",
  gridTemplateColumns: "1fr",
  gap: 16,
};

const cardStyle = {
  background: "rgba(15, 23, 42, 0.92)",
  borderRadius: 16,
  boxShadow: "0 20px 40px rgba(0,0,0,0.35)",
  padding: 20,
  border: "1px solid rgba(148,163,184,0.25)",
};

const lbCardStyle = {
  background: "#ffffff",
  borderRadius: 16,
  boxShadow: "0 20px 40px rgba(0,0,0,0.20)",
  padding: 20,
};

const titleStyle = {
  textAlign: "center",
  marginBottom: 6,
  color: "#e2e8f0",
  letterSpacing: "-0.5px",
};

const subtitleStyle = {
  textAlign: "center",
  color: "#94a3b8",
  marginBottom: 16,
};

const sectionTitle = {
  fontWeight: 900,
  marginBottom: 10,
  fontSize: 14,
  color: "#e2e8f0",
};

const uploadStyle = {
  display: "block",
  border: "2px dashed rgba(148,163,184,0.5)",
  borderRadius: 12,
  padding: 16,
  textAlign: "center",
  cursor: "pointer",
  marginBottom: 12,
  color: "#e2e8f0",
  fontWeight: 800,
};

const inputStyle = {
  width: "100%",
  padding: 12,
  marginBottom: 10,
  borderRadius: 10,
  border: "1px solid rgba(148,163,184,0.35)",
  fontSize: 14,
  background: "rgba(2,6,23,0.35)",
  color: "#e2e8f0",
  outline: "none",
};

const primaryBtn = {
  width: "100%",
  padding: 12,
  borderRadius: 12,
  border: "none",
  background: "#4f46e5",
  color: "#fff",
  fontWeight: 900,
  cursor: "pointer",
  marginTop: 6,
};

const ghostBtn = {
  width: "100%",
  padding: 12,
  borderRadius: 12,
  border: "1px solid rgba(148,163,184,0.5)",
  background: "#fff",
  color: "#0b1c2d",
  fontWeight: 900,
  cursor: "pointer",
  marginTop: 10,
};

const dangerBtn = {
  width: "100%",
  padding: 12,
  borderRadius: 12,
  border: "none",
  background: "#ef4444",
  color: "#fff",
  fontWeight: 900,
  cursor: "pointer",
  marginTop: 10,
};

const smallBtn = {
  padding: "8px 10px",
  borderRadius: 10,
  border: "1px solid #e2e8f0",
  background: "#fff",
  cursor: "pointer",
  fontWeight: 800,
  color: "#0b1c2d",
};

const errStyle = {
  background: "rgba(239,68,68,0.18)",
  color: "#fecaca",
  padding: 10,
  borderRadius: 12,
  marginBottom: 12,
  border: "1px solid rgba(239,68,68,0.35)",
};

const shareBox = {
  background: "#ffffff",
  padding: 12,
  borderRadius: 12,
  marginBottom: 12,
  border: "1px solid #e5e7eb",
};

const shareInput = {
  width: "100%",
  padding: 10,
  borderRadius: 10,
  border: "1px solid #ddd",
  fontSize: 12,
  color: "#0b1c2d",
};

const copyOkStyle = {
  marginTop: 8,
  fontSize: 12,
  fontWeight: 900,
  color: "#22c55e",
};
