import crypto from "crypto";
import { Redis } from "@upstash/redis";

const REDIS_KEY = "pandamusic:concerts";
const CLOUDINARY_FOLDER = "SbatuffoBlog/pandamusic/img";
const CLOUD_NAME_DEFAULT = "qq5jzhsp";

function makeSeedImages(concertoId, count) {
  return Array.from({ length: count }, (_, i) => {
    const num = i + 1;
    const fileName = `${concertoId}_${num}`;
    return {
      url: `https://res.cloudinary.com/${CLOUD_NAME_DEFAULT}/image/upload/${fileName}.jpg`,
      publicId: fileName,
      type: "image",
    };
  });
}

const SEED_CONCERTS = [
  {
    id: "concerto_1",
    title: "Vasco",
    location: "Trento",
    date: "20 maggio 2022",
    color: "#01f9a6",
    images: makeSeedImages("concerto_1", 10),
  },
  {
    id: "concerto_2",
    title: "Cristina",
    location: "Bussolengo",
    date: "30 giugno 2023",
    color: "#ff4757",
    images: makeSeedImages("concerto_2", 2),
  },
  {
    id: "concerto_3",
    title: "GemBoy",
    location: "Pergine",
    date: "13 giugno 2026",
    color: "#d0ff01",
    images: makeSeedImages("concerto_3", 3),
  },
  {
    id: "concerto_4",
    title: "Max Pezzali",
    location: "Padova",
    date: "09 luglio 2026",
    color: "#000f63",
    images: makeSeedImages("concerto_4", 8),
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

function inferMediaType(url = "", explicitType = "") {
  if (explicitType === "video" || explicitType === "image") return explicitType;
  if (url.startsWith("data:video/") || url.includes("/video/upload/")) return "video";
  if (/\.(mp4|avi|mov|webm|mkv|m4v|3gp|ogv)(\?|#|$)/i.test(url)) return "video";
  return "image";
}

function normalizeImageEntry(img) {
  if (!img) return null;
  if (typeof img === "string") {
    return { url: img, publicId: null, type: inferMediaType(img) };
  }
  if (typeof img === "object" && img.url) {
    return {
      url: img.url,
      publicId: img.publicId || null,
      type: inferMediaType(img.url, img.type || img.resourceType),
    };
  }
  return null;
}

function normalizeRemovedEntry(entry) {
  if (!entry) return null;
  if (typeof entry === "string") {
    return { publicId: entry, type: "image" };
  }
  if (typeof entry === "object" && entry.publicId) {
    return {
      publicId: entry.publicId,
      type: entry.type === "video" ? "video" : "image",
    };
  }
  return null;
}

async function destroyCloudinaryAsset(entry, cloudName, apiKey, apiSecret) {
  const target = normalizeRemovedEntry(entry);
  if (!target?.publicId || !apiKey || !apiSecret) return;

  const resourceType = target.type === "video" ? "video" : "image";
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinary(
    { public_id: target.publicId, timestamp: String(timestamp) },
    apiSecret
  );

  const destroyRes = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/destroy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        public_id: target.publicId,
        api_key: apiKey,
        timestamp,
        signature,
      }),
    }
  );
  if (!destroyRes.ok) {
    const errText = await destroyRes.text();
    console.warn(`Errore destroy ${resourceType} Cloudinary:`, errText);
  }
}

function buildDirectUploadSignature(concertId, mediaType, index, cloudName, apiKey, apiSecret) {
  if (!apiKey || !apiSecret) {
    throw new Error("Configurazione Cloudinary mancante.");
  }

  const safeConcertId = String(concertId || "concerto").replace(/[^a-zA-Z0-9_-]/g, "_");
  const resourceType = mediaType === "video" ? "video" : "image";
  const assetFolder = `${CLOUDINARY_FOLDER}/${safeConcertId}`;
  const publicId = `${safeConcertId}_${Date.now()}_${index}`;
  const timestamp = Math.floor(Date.now() / 1000);

  const paramsToSign = {
    asset_folder: assetFolder,
    overwrite: "true",
    public_id: publicId,
    timestamp: String(timestamp),
  };
  const signature = signCloudinary(paramsToSign, apiSecret);

  return {
    cloudName,
    apiKey,
    resourceType,
    assetFolder,
    publicId,
    overwrite: "true",
    timestamp,
    signature,
  };
}

async function uploadCloudinaryMedia(dataUrl, mediaType, concertId, index, cloudName, apiKey, apiSecret) {
  const sig = buildDirectUploadSignature(
    concertId,
    mediaType,
    index,
    cloudName,
    apiKey,
    apiSecret
  );

  const uploadRes = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/${sig.resourceType}/upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file: dataUrl,
        api_key: sig.apiKey,
        timestamp: sig.timestamp,
        signature: sig.signature,
        asset_folder: sig.assetFolder,
        public_id: sig.publicId,
        overwrite: true,
      }),
    }
  );

  const uploadData = await uploadRes.json();
  if (!uploadRes.ok) {
    const msg = uploadData?.error?.message || JSON.stringify(uploadData);
    throw new Error(`Errore caricamento ${sig.resourceType} su Cloudinary: ${msg}`);
  }

  return {
    url: uploadData.secure_url,
    publicId: uploadData.public_id,
    type: sig.resourceType,
  };
}

async function readConcerts(client) {
  const raw = await client.get(REDIS_KEY);
  if (raw === null || raw === undefined) {
    await client.set(REDIS_KEY, SEED_CONCERTS);
    return SEED_CONCERTS;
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
      const concerts = await readConcerts(client);
      return res.status(200).json({ concerts });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ message: "Metodo non consentito" });
    }

    const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || CLOUD_NAME_DEFAULT;
    const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
    const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

    const body = req.body || {};

    if (body.action === "sign") {
      if (!body.concertId) {
        return res.status(400).json({ message: "ID concerto mancante per la firma." });
      }
      const mediaType = body.mediaType === "video" ? "video" : "image";
      const index = Number.isInteger(body.index) ? body.index : 0;
      const signData = buildDirectUploadSignature(
        body.concertId,
        mediaType,
        index,
        CLOUD_NAME,
        CLOUDINARY_API_KEY,
        CLOUDINARY_API_SECRET
      );
      return res.status(200).json(signData);
    }

    const currentConcerts = await readConcerts(client);

    if (body.action === "delete" && body.id) {
      const target = currentConcerts.find((c) => c.id === body.id);
      if (target && Array.isArray(target.images)) {
        for (const rawImg of target.images) {
          const img = normalizeImageEntry(rawImg);
          if (img?.publicId) {
            await destroyCloudinaryAsset(
              img,
              CLOUD_NAME,
              CLOUDINARY_API_KEY,
              CLOUDINARY_API_SECRET
            );
          }
        }
      }

      const updatedConcerts = currentConcerts.filter((c) => c.id !== body.id);
      await client.set(REDIS_KEY, updatedConcerts);

      return res.status(200).json({
        message: "Concerto eliminato con successo!",
        concerts: updatedConcerts,
      });
    }

    if (body.action === "save" && body.concert) {
      const incoming = body.concert;
      if (!incoming.id || !incoming.title || !incoming.location || !incoming.date) {
        return res.status(400).json({ message: "Dati concerto incompleti." });
      }

      const incomingImages = Array.isArray(incoming.images) ? incoming.images : [];
      const uploadTasks = incomingImages.map(async (item, i) => {
        const rawUrl = typeof item === "string" ? item : item?.url;
        if (!rawUrl) return null;

        const isDataImage = rawUrl.startsWith("data:image/");
        const isDataVideo = rawUrl.startsWith("data:video/");

        if (isDataImage || isDataVideo) {
          const mediaType = isDataVideo ? "video" : "image";
          return uploadCloudinaryMedia(
            rawUrl,
            mediaType,
            incoming.id,
            i,
            CLOUD_NAME,
            CLOUDINARY_API_KEY,
            CLOUDINARY_API_SECRET
          );
        }
        return normalizeImageEntry(item);
      });

      const processedImages = (await Promise.all(uploadTasks)).filter(Boolean);

      const removedEntries = Array.isArray(body.removedPublicIds)
        ? body.removedPublicIds
        : [];
      for (const entry of removedEntries) {
        await destroyCloudinaryAsset(
          entry,
          CLOUD_NAME,
          CLOUDINARY_API_KEY,
          CLOUDINARY_API_SECRET
        );
      }

      const savedConcert = {
        id: incoming.id,
        title: incoming.title,
        location: incoming.location,
        date: incoming.date,
        color: incoming.color || "#01f9a6",
        images: processedImages,
      };

      const existingIdx = currentConcerts.findIndex((c) => c.id === savedConcert.id);
      const updatedConcerts =
        existingIdx >= 0
          ? currentConcerts.map((c, i) => (i === existingIdx ? savedConcert : c))
          : [...currentConcerts, savedConcert];

      await client.set(REDIS_KEY, updatedConcerts);

      return res.status(200).json({
        message: "Concerto salvato con successo!",
        concert: savedConcert,
        concerts: updatedConcerts,
      });
    }

    if (Array.isArray(body)) {
      await client.set(REDIS_KEY, body);
      return res.status(200).json({
        message: "Concerti aggiornati con successo!",
        concerts: body,
      });
    }

    return res.status(400).json({ message: "Richiesta non valida." });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: error.message || "Errore interno" });
  }
}