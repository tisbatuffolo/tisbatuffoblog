export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ message: "Metodo non consentito" });
  }

  const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
  const REPO_OWNER = "tisbatuffolo";
  const REPO_NAME = "tisbatuffoblog";
  const JSON_PATH = "pandamusic/pandasong.json";
  const SONGS_DIR = "pandamusic/pandasong";

  if (!GITHUB_TOKEN) {
    return res.status(500).json({ message: "GITHUB_TOKEN non configurato" });
  }

  const ghHeaders = {
    Authorization: `token ${GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
  };

  async function getGithubFile(path) {
    const response = await fetch(
      `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeURIComponent(path).replace(/%2F/g, "/")}`,
      { headers: { Authorization: `token ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" } }
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Errore lettura GitHub (${path}): ${errText}`);
    }
    return response.json();
  }

  async function putGithubFile(path, base64Content, message, sha = null) {
    const body = { message, content: base64Content };
    if (sha) body.sha = sha;

    const response = await fetch(
      `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeURIComponent(path).replace(/%2F/g, "/")}`,
      {
        method: "PUT",
        headers: ghHeaders,
        body: JSON.stringify(body),
      }
    );
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Errore scrittura GitHub (${path}): ${errText}`);
    }
    return response.json();
  }

  async function deleteGithubFile(path, sha, message) {
    const response = await fetch(
      `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeURIComponent(path).replace(/%2F/g, "/")}`,
      {
        method: "DELETE",
        headers: ghHeaders,
        body: JSON.stringify({ message, sha }),
      }
    );
    if (!response.ok && response.status !== 404) {
      const errText = await response.text();
      throw new Error(`Errore eliminazione GitHub (${path}): ${errText}`);
    }
  }

  function sanitizeFileName(name) {
    return String(name || "")
      .replace(/^.*[/\\]/, "")
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .replace(/_{2,}/g, "_")
      .slice(0, 120);
  }

  try {
    const { action = "upload", fileName, base64Data, title, songs } = req.body || {};
    const safeName = sanitizeFileName(fileName);

    const existingJson = await getGithubFile(JSON_PATH);
    let currentSongs = [];
    if (existingJson?.content) {
      const decoded = Buffer.from(existingJson.content, "base64").toString("utf8");
      currentSongs = JSON.parse(decoded);
    }

    if (action === "delete") {
      if (!safeName) {
        return res.status(400).json({ message: "Nome file mancante per l'eliminazione" });
      }

      const audioPath = `${SONGS_DIR}/${safeName}`;
      const existingAudio = await getGithubFile(audioPath);
      if (existingAudio?.sha) {
        await deleteGithubFile(
          audioPath,
          existingAudio.sha,
          `Delete ${safeName} via PandaMusic UI`
        );
      }

      const updatedSongs = Array.isArray(songs)
        ? songs
        : currentSongs.filter((s) => s.file !== safeName);

      const jsonBase64 = Buffer.from(JSON.stringify(updatedSongs, null, 2)).toString("base64");
      await putGithubFile(
        JSON_PATH,
        jsonBase64,
        `Remove ${safeName} from pandasong.json`,
        existingJson?.sha || null
      );

      return res.status(200).json({ message: "PandaSong eliminata con successo!", songs: updatedSongs });
    }

    // action === "upload"
    if (!safeName || !base64Data) {
      return res.status(400).json({ message: "File audio o nome mancante" });
    }

    const cleanBase64 = String(base64Data).includes(",")
      ? String(base64Data).split(",")[1]
      : String(base64Data);

    const audioPath = `${SONGS_DIR}/${safeName}`;
    const existingAudio = await getGithubFile(audioPath);
    await putGithubFile(
      audioPath,
      cleanBase64,
      `Upload ${safeName} via PandaMusic UI`,
      existingAudio?.sha || null
    );

    const cleanTitle =
      (title && String(title).trim()) || safeName.replace(/\.[^/.]+$/, "");

    const newEntry = {
      id: `${cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}`,
      file: safeName,
      title: cleanTitle,
      url: `pandasong/${safeName}`,
      addedAt: new Date().toISOString(),
    };

    const filtered = currentSongs.filter((s) => s.file !== safeName);
    const updatedSongs = [...filtered, newEntry];

    const jsonBase64 = Buffer.from(JSON.stringify(updatedSongs, null, 2)).toString("base64");
    await putGithubFile(
      JSON_PATH,
      jsonBase64,
      `Update pandasong.json with ${safeName}`,
      existingJson?.sha || null
    );

    return res.status(200).json({
      message: "PandaSong caricata con successo!",
      song: newEntry,
      songs: updatedSongs,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: error.message || "Errore interno" });
  }
}