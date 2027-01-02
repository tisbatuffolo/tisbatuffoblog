import crypto from "crypto";
import { Redis } from "@upstash/redis";

const REDIS_KEY = "girettimap:giri";
const CLOUDINARY_FOLDER = "SbatuffoBlog/girettimap/img_giri";
const CLOUD_NAME_DEFAULT = "qq5jzhsp";
const MAX_GIRI = 9;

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

function parseGiriPayload(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object" && Array.isArray(raw.giri)) return raw.giri;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    const normalized = trimmed.startsWith("{") && trimmed.endsWith("}") ? `[${trimmed}]` : trimmed;
    try {
      const parsed = JSON.parse(normalized);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.giri)) return parsed.giri;
    } catch {
      return [];
    }
  }
  return [];
}

async function readGiri(client) {
  const raw = await client.get(REDIS_KEY);
  return parseGiriPayload(raw).slice(0, MAX_GIRI);
}

function extractRouteId(link = "") {
  const match = String(link).match(/\/(\d+)\/?(?:#.*)?$/);
  return match ? match[1] : null;
}

function buildPublicId(index, link) {
  const routeId = extractRouteId(link);
  const safeId = routeId ? `_${routeId}` : "";
  return `giro${index + 1}${safeId}`;
}

async function resolveCoverUrlFromOutdooractive(link) {
  if (!link) return null;
  try {
    const res = await fetch(link, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; SbatuffoBlogBot/1.0)",
        "Accept-Language": "it-IT,it;q=0.9",
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
      html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
    return ogMatch?.[1] || null;
  } catch {
    return null;
  }
}

async function fetchImageAsDataUri(imageUrl) {
  const res = await fetch(imageUrl, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; SbatuffoBlogBot/1.0)" },
  });
  if (!res.ok) {
    throw new Error(`Impossibile scaricare immagine (${res.status}) da ${imageUrl}`);
  }
  const contentType = res.headers.get("content-type") || "image/webp";
  const mime = contentType.split(";")[0].trim();
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) {
    throw new Error("Immagine vuota");
  }
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

async function uploadCoverToCloudinary(sourceUrl, index, link, cloudName, apiKey, apiSecret) {
  const publicId = buildPublicId(index, link);
  const timestamp = Math.floor(Date.now() / 1000);

  const paramsToSign = {
    asset_folder: CLOUDINARY_FOLDER,
    overwrite: "true",
    public_id: publicId,
    timestamp: String(timestamp),
  };
  const signature = signCloudinary(paramsToSign, apiSecret);

  const filePayload = sourceUrl.startsWith("data:")
    ? sourceUrl
    : await fetchImageAsDataUri(sourceUrl);

  const uploadRes = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        file: filePayload,
        api_key: apiKey,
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
    throw new Error(`Errore upload Cloudinary (${publicId}): ${msg}`);
  }

  return {
    url: uploadData.secure_url,
    publicId: uploadData.public_id,
  };
}

function normalizeIncomingGiri(body) {
  const list = Array.isArray(body) ? body : Array.isArray(body?.giri) ? body.giri : [];
  return list
    .filter((item) => item && item.titolo && item.link)
    .slice(0, MAX_GIRI)
    .map((item) => ({
      titolo: String(item.titolo).trim(),
      link: String(item.link).trim(),
      img: item.img ? String(item.img).trim() : "",
    }));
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
      const giri = await readGiri(client);
      return res.status(200).json({ giri });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ message: "Metodo non consentito" });
    }

    const body = req.body || {};
    const incoming = normalizeIncomingGiri(body);

    if (!incoming.length) {
      return res.status(400).json({ message: "Nessun giro valido ricevuto." });
    }

    const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || CLOUD_NAME_DEFAULT;
    const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
    const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

    const existing = await readGiri(client);
    const existingByLink = new Map(existing.map((g) => [g.link, g]));

    const updated = [];
    for (let i = 0; i < incoming.length; i++) {
      const item = incoming[i];
      const expectedPublicId = buildPublicId(i, item.link);
      const prev = existingByLink.get(item.link);

      const alreadyOnCloudinary =
        prev &&
        typeof prev.img === "string" &&
        prev.img.includes("res.cloudinary.com") &&
        prev.cloudinaryPublicId === expectedPublicId &&
        prev.titolo === item.titolo;

      if (alreadyOnCloudinary) {
        updated.push({
          titolo: item.titolo,
          link: item.link,
          img: prev.img,
          cloudinaryPublicId: prev.cloudinaryPublicId,
        });
        continue;
      }

      let finalImg = prev?.img && prev.img.includes("res.cloudinary.com") ? prev.img : item.img;
      let publicId = prev?.cloudinaryPublicId || expectedPublicId;

      if (CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET) {
        const candidateSource =
          item.img || (await resolveCoverUrlFromOutdooractive(item.link));

        if (candidateSource) {
          try {
            const uploaded = await uploadCoverToCloudinary(
              candidateSource,
              i,
              item.link,
              CLOUD_NAME,
              CLOUDINARY_API_KEY,
              CLOUDINARY_API_SECRET
            );
            finalImg = uploaded.url;
            publicId = uploaded.publicId;
          } catch (uploadErr) {
            console.warn(`Fallback immagine per "${item.titolo}":`, uploadErr.message);
          }
        }
      }

      updated.push({
        titolo: item.titolo,
        link: item.link,
        img: finalImg || "img/pandamappa.png",
        cloudinaryPublicId: publicId,
      });
    }

    await client.set(REDIS_KEY, updated);

    return res.status(200).json({
      message: "GirettiMap aggiornata su Redis e Cloudinary.",
      giri: updated,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: error.message || "Errore interno" });
  }
}