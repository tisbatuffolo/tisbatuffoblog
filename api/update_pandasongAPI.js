import crypto from "crypto";
import { Redis } from "@upstash/redis";

const REDIS_KEY = "pandamusic:songs";
const CLOUDINARY_FOLDER = "SbatuffoBlog/pandamusic/pandasong";

const SEED_SONGS = [
  {
    id: "panda-plose",
    file: "PandaPlose.mp3",
    publicId: `${CLOUDINARY_FOLDER}/PandaPlose`,
    title: "PandaPlose",
    url: "https://res.cloudinary.com/qq5jzhsp/video/upload/SbatuffoBlog/pandamusic/pandasong/PandaPlose.mp3",
    addedAt: "2026-12-23T00:00:00.000Z",
  },
  {
    id: "panda-natale",
    file: "PandaNatale.mp3",
    publicId: "PandaNatale",
    title: "PandaNatale",
    url: "https://res.cloudinary.com/qq5jzhsp/video/upload/v1798037934/PandaNatale.mp3",
    addedAt: "2026-12-23T00:00:00.000Z",
  },
];

let redis;

function getRedis() {
  if (!redis) {
    const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) {
      throw new Error("Configurazione Redis mancante in Vercel.");
    }
    redis = new Redis({ url, token });
  }
  return redis;
}

function signCloudinary(params, apiSecret) {
  const payload =
    Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join("&") + apiSecret;
  return crypto.createHash("sha1").update(payload).digest("hex");
}

function sanitizeBaseName(name) {
  return String(name || "")
    .replace(/^.*[/\\]/, "")
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_{2,}/g, "_")
    .slice(0, 80);
}

function sanitizeFileName(name) {
  return String(name || "")
    .replace(/^.*[/\\]/, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .slice(0, 120);
}

async function readSongs(client) {
  const raw = await client.get(REDIS_KEY);
  if (raw === null || raw === undefined) {
    await client.set(REDIS_KEY, SEED_SONGS);
    return SEED_SONGS;
  }
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const client = getRedis();

    if (req.method === "GET") {
      const songs = await readSongs(client);
      return res.status(200).json({ songs });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ message: "Metodo non consentito" });
    }

    const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || "qq5jzhsp";
    const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
    const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

    const { action = "upload", id, fileName, base64Data, title, songs } = req.body || {};
    const safeName = sanitizeFileName(fileName);
    const currentSongs = await readSongs(client);

    if (action === "rename") {
      const cleanTitle = String(title || "").trim();
      if (!cleanTitle) {
        return res.status(400).json({ message: "Titolo mancante per la modifica" });
      }

      const idx = currentSongs.findIndex(
        (s) => (id && s.id === id) || (safeName && s.file === safeName)
      );
      if (idx < 0) {
        return res.status(404).json({ message: "PandaSong non trovata" });
      }

      const updatedSongs = currentSongs.map((song, i) =>
        i === idx ? { ...song, title: cleanTitle } : song
      );
      await client.set(REDIS_KEY, updatedSongs);

      return res.status(200).json({
        message: "PandaSong modificata con successo!",
        song: updatedSongs[idx],
        songs: updatedSongs,
      });
    }

    if (action === "delete") {
      const target = currentSongs.find(
        (s) => (id && s.id === id) || (safeName && s.file === safeName)
      );

      if (target?.publicId && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = signCloudinary(
          { public_id: target.publicId, timestamp: String(timestamp) },
          CLOUDINARY_API_SECRET
        );

        const destroyRes = await fetch(
          `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/video/destroy`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              public_id: target.publicId,
              api_key: CLOUDINARY_API_KEY,
              timestamp,
              signature,
            }),
          }
        );
        if (!destroyRes.ok) {
          const errText = await destroyRes.text();
          console.warn("Errore destroy Cloudinary:", errText);
        }
      }

      const updatedSongs = Array.isArray(songs)
        ? songs
        : currentSongs.filter(
            (s) => !((id && s.id === id) || (safeName && s.file === safeName))
          );

      await client.set(REDIS_KEY, updatedSongs);
      return res.status(200).json({
        message: "PandaSong eliminata con successo!",
        songs: updatedSongs,
      });
    }

    if (!safeName || !base64Data) {
      return res.status(400).json({ message: "File audio o nome mancante" });
    }
    if (!CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      return res.status(500).json({
        message: "Configurazione Cloudinary mancante.",
      });
    }

    const rawBase64 = String(base64Data).includes(",")
      ? String(base64Data).split(",").pop()
      : String(base64Data);

    const baseName = sanitizeBaseName(safeName) || "pandasong";
    const uniqueSuffix = Date.now();
    const publicId = `${baseName}_${uniqueSuffix}`;
    const timestamp = Math.floor(Date.now() / 1000);

    const paramsToSign = {
      asset_folder: CLOUDINARY_FOLDER,
      overwrite: "true",
      public_id: publicId,
      timestamp: String(timestamp),
    };
    const signature = signCloudinary(paramsToSign, CLOUDINARY_API_SECRET);

    const uploadRes = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/video/upload`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file: `data:application/octet-stream;base64,${rawBase64}`,
          api_key: CLOUDINARY_API_KEY,
          timestamp,
          signature,
          asset_folder: CLOUDINARY_FOLDER,
          public_id: publicId,
          overwrite: true,
        }),
      }
    );

    const uploadData = await uploadRes.json();
    if (!uploadRes.ok) {
      const msg = uploadData?.error?.message || JSON.stringify(uploadData);
      throw new Error(`Errore caricamento audio su Cloudinary: ${msg}`);
    }

    const cleanTitle =
      (title && String(title).trim()) || safeName.replace(/\.[^/.]+$/, "");

    const newEntry = {
      id: `${baseName.toLowerCase()}-${uniqueSuffix}`,
      file: safeName,
      publicId: uploadData.public_id,
      title: cleanTitle,
      url: uploadData.secure_url,
      addedAt: new Date().toISOString(),
    };

    const updatedSongs = [...currentSongs, newEntry];
    await client.set(REDIS_KEY, updatedSongs);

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