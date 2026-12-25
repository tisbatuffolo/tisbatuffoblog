import crypto from "crypto";
import { Redis } from "@upstash/redis";

const REDIS_KEY = "pandaccessori:dati";
const CLOUDINARY_FOLDER_BASE = "SbatuffoBlog/pandaccessori";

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

function createEmptyDb() {
  return {
    ambienti: {
      casasbatuffolone: {
        ambiente: "casasbatuffolone",
        rooms: {
          bagno: [],
          cantina: [],
          corridoio: [],
          lettone: [],
          terrazzo: [],
          cucina: [],
          pandabox: [],
          extra_pandabox: [],
          salotto: [],
          mondo: [],
          extra_mondo: [],
        },
      },
      cameretta: { ambiente: "cameretta", items: [] },
      gazy: { ambiente: "gazy", items: [] },
      konad: { ambiente: "konad", items: [] },
      progetto: { ambiente: "progetto", items: [] },
    },
  };
}

function normalizeDb(raw) {
  const base = createEmptyDb();
  if (!raw || typeof raw !== "object") return base;

  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return base;
    }
  }

  const srcAmbienti = parsed.ambienti && typeof parsed.ambienti === "object" ? parsed.ambienti : parsed;

  const casaSrc = srcAmbienti.casasbatuffolone || {};
  const roomsSrc = casaSrc.rooms || {};
  for (const roomKey of Object.keys(base.ambienti.casasbatuffolone.rooms)) {
    base.ambienti.casasbatuffolone.rooms[roomKey] = Array.isArray(roomsSrc[roomKey])
      ? roomsSrc[roomKey]
      : [];
  }

  for (const envKey of ["cameretta", "gazy", "konad", "progetto"]) {
    const envObj = srcAmbienti[envKey] || {};
    base.ambienti[envKey].items = Array.isArray(envObj.items) ? envObj.items : [];
  }

  return base;
}

function parseLocation({ ambiente, stanza, targetDir, arrayName }) {
  let env = ambiente;
  let room = stanza || null;

  if (!env && typeof targetDir === "string") {
    if (targetDir.includes("casasbatuffolone")) {
      env = "casasbatuffolone";
      if (targetDir.includes("extra_pandabox")) room = "extra_pandabox";
      else if (targetDir.includes("extra_mondo")) room = "extra_mondo";
      else if (targetDir.includes("pandabox")) room = "pandabox";
      else if (targetDir.includes("mondo")) room = "mondo";
      else {
        const m = targetDir.match(/casasbatuffolone\/([^/]+)/);
        room = m ? m[1] : "salotto";
      }
    } else {
      env = targetDir.replace(/^.*img\//, "").split("/")[0] || "cameretta";
    }
  }

  if (!room && typeof arrayName === "string" && arrayName.startsWith("dati_")) {
    const candidate = arrayName.replace(/^dati_/, "");
    if (candidate in createEmptyDb().ambienti.casasbatuffolone.rooms) {
      env = "casasbatuffolone";
      room = candidate;
    }
  }

  if (env === "casa") env = "casasbatuffolone";
  if (env === "casasbatuffolone" && !room) room = "salotto";

  return { ambiente: env, stanza: env === "casasbatuffolone" ? room : null };
}

function slugPublicId(titolo) {
  const cleaned = String(titolo || "pandaccessorio")
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "_");
  return `${cleaned || "pandaccessorio"}_${Date.now()}`;
}

async function uploadToCloudinary({ titolo, imageB64, mimeType, ambiente, stanza }) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || "qq5jzhsp";
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error("Configurazione Cloudinary (CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET) mancante.");
  }

  const rawBase64 = String(imageB64).includes(",")
    ? String(imageB64).split(",").pop()
    : String(imageB64);

  const folder = stanza
    ? `${CLOUDINARY_FOLDER_BASE}/${ambiente}/${stanza}`
    : `${CLOUDINARY_FOLDER_BASE}/${ambiente}`;
  const publicId = slugPublicId(titolo);
  const timestamp = Math.floor(Date.now() / 1000);

  const paramsToSign = {
    asset_folder: folder,
    overwrite: "false",
    public_id: publicId,
    timestamp: String(timestamp),
  };
  const signaturePayload =
    Object.keys(paramsToSign)
      .sort()
      .map((k) => `${k}=${paramsToSign[k]}`)
      .join("&") + apiSecret;
  const signature = crypto.createHash("sha1").update(signaturePayload).digest("hex");

  const safeMime = mimeType || "image/jpeg";
  const uploadRes = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      file: `data:${safeMime};base64,${rawBase64}`,
      api_key: apiKey,
      timestamp,
      signature,
      asset_folder: folder,
      public_id: publicId,
      overwrite: false,
    }),
  });

  const data = await uploadRes.json();
  if (!uploadRes.ok) {
    throw new Error(`Errore upload Cloudinary: ${data?.error?.message || JSON.stringify(data)}`);
  }

  const ext = data.format || "jpg";
  return {
    fileNameOriginale: `${titolo}.${ext}`,
    publicId: data.public_id,
    url: data.secure_url,
  };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ message: "Metodo non consentito" });

  try {
    const {
      titolo,
      imageB64,
      mimeType,
      ambiente: rawAmbiente,
      stanza: rawStanza,
      targetDir,
      arrayName,
      pandaforma,
    } = req.body || {};

    if (!titolo || !imageB64) {
      return res.status(400).json({ error: "Titolo e immagine sono obbligatori." });
    }

    const { ambiente, stanza } = parseLocation({
      ambiente: rawAmbiente,
      stanza: rawStanza,
      targetDir,
      arrayName,
    });

    const immagine = await uploadToCloudinary({
      titolo: titolo.trim(),
      imageB64,
      mimeType,
      ambiente,
      stanza,
    });

    const client = getRedis();
    const db = normalizeDb(await client.get(REDIS_KEY));

    const isExtra = stanza === "extra_pandabox" || stanza === "extra_mondo";
    const extraGroup =
      stanza === "pandabox" || stanza === "extra_pandabox"
        ? "pandabox"
        : stanza === "mondo" || stanza === "extra_mondo"
          ? "mondo"
          : null;

    const targetList =
      ambiente === "casasbatuffolone"
        ? db.ambienti.casasbatuffolone.rooms[stanza]
        : db.ambienti[ambiente]?.items;

    if (!Array.isArray(targetList)) {
      return res.status(400).json({ error: `Ambiente/stanza non valido: ${ambiente}/${stanza}` });
    }

    const prefix = ambiente === "casasbatuffolone" ? `casa_${stanza}` : ambiente;
    const newItem = {
      id: `${prefix}_${Date.now()}`,
      titolo: titolo.trim(),
      ambiente,
      stanza,
      isExtra,
      extraGroup,
      pandaforma: Boolean(pandaforma),
      immagine,
    };

    targetList.push(newItem);
    await client.set(REDIS_KEY, db);

    return res.status(200).json({
      message: "Immagine e dati salvati su Cloudinary e Redis!",
      item: newItem,
      ambienti: db.ambienti,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
}