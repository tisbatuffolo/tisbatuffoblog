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

function resolveExtraRoom({ stanza, targetDir, arrayName }) {
  if (stanza === "extra_pandabox" || stanza === "extra_mondo") return stanza;
  if (arrayName === "dati_extra_pandabox" || (targetDir || "").includes("extra_pandabox")) {
    return "extra_pandabox";
  }
  return "extra_mondo";
}

function slugPublicId(titolo) {
  const cleaned = String(titolo || "extra")
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "_");
  return `${cleaned || "extra"}_${Date.now()}`;
}

async function uploadExtraToCloudinary({ titolo, imageB64, mimeType, room }) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || "qq5jzhsp";
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!apiKey || !apiSecret) {
    throw new Error("Configurazione Cloudinary mancante.");
  }

  const rawBase64 = String(imageB64).includes(",")
    ? String(imageB64).split(",").pop()
    : String(imageB64);

  const folder = `${CLOUDINARY_FOLDER_BASE}/casasbatuffolone/${room}`;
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
    throw new Error(`Errore upload extra Cloudinary: ${data?.error?.message || JSON.stringify(data)}`);
  }

  const ext = data.format || "jpg";
  return {
    fileNameOriginale: `${titolo}.${ext}`,
    publicId: data.public_id,
    url: data.secure_url,
  };
}

async function deleteFromCloudinary(publicId) {
  if (!publicId) return;
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || "qq5jzhsp";
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!apiKey || !apiSecret) return;

  const timestamp = Math.floor(Date.now() / 1000);
  const signaturePayload = `invalidate=true&public_id=${publicId}&timestamp=${timestamp}${apiSecret}`;
  const signature = crypto.createHash("sha1").update(signaturePayload).digest("hex");

  await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      public_id: publicId,
      invalidate: "true",
      api_key: apiKey,
      timestamp,
      signature,
    }),
  });
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ message: "Metodo non consentito" });

  try {
    const body = req.body || {};
    const action = body.action || "update";
    const room = resolveExtraRoom(body);
    const extraGroup = room === "extra_pandabox" ? "pandabox" : "mondo";

    const client = getRedis();
    const db = normalizeDb(await client.get(REDIS_KEY));
    const list = db.ambienti.casasbatuffolone.rooms[room];

    if (action === "add") {
      if (!body.titolo || !body.imageB64) {
        return res.status(400).json({ error: "Titolo e immagine sono obbligatori." });
      }

      const immagine = await uploadExtraToCloudinary({
        titolo: body.titolo.trim(),
        imageB64: body.imageB64,
        mimeType: body.mimeType,
        room,
      });

      const newItem = {
        id: `casa_${room}_${Date.now()}`,
        titolo: body.titolo.trim(),
        ambiente: "casasbatuffolone",
        stanza: room,
        isExtra: true,
        extraGroup,
        pandaforma: false,
        immagine,
      };

      list.push(newItem);
      await client.set(REDIS_KEY, db);

      return res.status(200).json({
        message: "Nuovo oggetto extra aggiunto!",
        item: newItem,
        ambienti: db.ambienti,
      });
    }

    if (action === "update") {
      const idx = list.findIndex(
        (i) =>
          (body.id && i.id === body.id) ||
          (body.oldPublicId && i.immagine?.publicId === body.oldPublicId) ||
          (body.oldTitolo && i.titolo === body.oldTitolo)
      );
      if (idx === -1) {
        return res.status(404).json({ message: "Oggetto extra non trovato." });
      }

      const nextTitle = (body.newTitolo || list[idx].titolo || "").trim();
      list[idx] = {
        ...list[idx],
        titolo: nextTitle,
        immagine: {
          ...(list[idx].immagine || {}),
          fileNameOriginale: nextTitle
            ? `${nextTitle}.${(list[idx].immagine?.url || "").split(".").pop() || "jpg"}`
            : list[idx].immagine?.fileNameOriginale,
        },
      };

      await client.set(REDIS_KEY, db);
      return res.status(200).json({
        message: "Oggetto extra aggiornato con successo!",
        item: list[idx],
        ambienti: db.ambienti,
      });
    }

    if (action === "delete") {
      const idx = list.findIndex(
        (i) =>
          (body.id && i.id === body.id) ||
          (body.oldPublicId && i.immagine?.publicId === body.oldPublicId) ||
          (body.oldTitolo && i.titolo === body.oldTitolo)
      );
      if (idx === -1) {
        return res.status(404).json({ message: "Oggetto extra non trovato." });
      }

      const [removed] = list.splice(idx, 1);
      await deleteFromCloudinary(removed?.immagine?.publicId || body.oldPublicId);
      await client.set(REDIS_KEY, db);

      return res.status(200).json({
        message: "Oggetto extra eliminato con successo!",
        ambienti: db.ambienti,
      });
    }

    return res.status(400).json({ message: "Azione non valida" });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
}