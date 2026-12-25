import crypto from "crypto";
import { Redis } from "@upstash/redis";

const REDIS_KEY = "pandaccessori:dati";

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

function resolveTarget(db, ambiente, stanza) {
  const env = ambiente === "casa" ? "casasbatuffolone" : ambiente;
  if (env === "casasbatuffolone") {
    const room = stanza || "salotto";
    return { ambiente: env, stanza: room, list: db.ambienti.casasbatuffolone.rooms[room] };
  }
  return { ambiente: env, stanza: null, list: db.ambienti[env]?.items };
}

function parseLocationFromPath(dir, arrayName) {
  let env = null;
  let room = null;

  if (typeof dir === "string" && dir) {
    if (dir.includes("casasbatuffolone")) {
      env = "casasbatuffolone";
      if (dir.includes("extra_pandabox")) room = "extra_pandabox";
      else if (dir.includes("extra_mondo")) room = "extra_mondo";
      else if (dir.includes("pandabox")) room = "pandabox";
      else if (dir.includes("mondo")) room = "mondo";
      else {
        const m = dir.match(/casasbatuffolone\/([^/]+)/);
        room = m ? m[1] : "salotto";
      }
    } else {
      env = dir.replace(/^.*img\//, "").split("/")[0] || null;
    }
  }

  if (!env && typeof arrayName === "string" && arrayName.startsWith("dati_")) {
    const key = arrayName.replace(/^dati_/, "");
    if (key in createEmptyDb().ambienti.casasbatuffolone.rooms) {
      env = "casasbatuffolone";
      room = key;
    } else if (key in createEmptyDb().ambienti) {
      env = key;
    }
  }

  return { ambiente: env, stanza: room };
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

function findAndRemoveItem(db, { id, publicId, titolo, ambiente, stanza }) {
  const candidates = [];

  if (ambiente) {
    const t = resolveTarget(db, ambiente, stanza);
    if (Array.isArray(t.list)) candidates.push({ list: t.list, ambiente: t.ambiente, stanza: t.stanza });
  } else {
    for (const [roomKey, list] of Object.entries(db.ambienti.casasbatuffolone.rooms)) {
      candidates.push({ list, ambiente: "casasbatuffolone", stanza: roomKey });
    }
    for (const envKey of ["cameretta", "gazy", "konad", "progetto"]) {
      candidates.push({ list: db.ambienti[envKey].items, ambiente: envKey, stanza: null });
    }
  }

  for (const c of candidates) {
    const idx = c.list.findIndex((item) => {
      if (id && item.id === id) return true;
      if (publicId && item.immagine?.publicId === publicId) return true;
      if (titolo && item.titolo === titolo) return true;
      return false;
    });
    if (idx !== -1) {
      const [removed] = c.list.splice(idx, 1);
      return { removed, from: c };
    }
  }

  return null;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    const client = getRedis();

    if (req.method === "GET") {
      const db = normalizeDb(await client.get(REDIS_KEY));
      return res.status(200).json({ ambienti: db.ambienti });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ message: "Metodo non consentito" });
    }

    const body = req.body || {};
    const action = body.action || "update";
    const db = normalizeDb(await client.get(REDIS_KEY));

    if (action === "delete") {
      const oldLoc = parseLocationFromPath(body.oldTargetDir, body.oldArrayName);
      const found = findAndRemoveItem(db, {
        id: body.id,
        publicId: body.oldPublicId || body.immagine?.publicId,
        titolo: body.oldTitolo,
        ambiente: body.oldAmbiente || oldLoc.ambiente,
        stanza: body.oldStanza || oldLoc.stanza,
      });

      if (!found) {
        return res.status(404).json({ message: "Pandaccessorio non trovato in Redis." });
      }

      const publicId = found.removed?.immagine?.publicId || body.oldPublicId;
      await deleteFromCloudinary(publicId);
      await client.set(REDIS_KEY, db);

      return res.status(200).json({
        message: "Pandaccessorio eliminato con successo!",
        ambienti: db.ambienti,
      });
    }

    if (action === "update") {
      const oldLoc = parseLocationFromPath(body.oldTargetDir, body.oldArrayName);
      const newLoc = parseLocationFromPath(body.newTargetDir, body.newArrayName);

      const found = findAndRemoveItem(db, {
        id: body.id,
        publicId: body.oldPublicId || body.immagine?.publicId,
        titolo: body.oldTitolo,
        ambiente: body.oldAmbiente || oldLoc.ambiente,
        stanza: body.oldStanza || oldLoc.stanza,
      });

      if (!found) {
        return res.status(404).json({ message: "Pandaccessorio da aggiornare non trovato." });
      }

      const targetEnv = body.newAmbiente || newLoc.ambiente || found.from.ambiente;
      const targetRoom =
        targetEnv === "casasbatuffolone"
          ? body.newStanza ?? newLoc.stanza ?? found.from.stanza ?? "salotto"
          : null;

      const target = resolveTarget(db, targetEnv, targetRoom);
      if (!Array.isArray(target.list)) {
        return res.status(400).json({ message: "Destinazione non valida." });
      }

      const nextTitle = (body.newTitolo || found.removed.titolo || "").trim();
      const updatedItem = {
        ...found.removed,
        titolo: nextTitle,
        ambiente: target.ambiente,
        stanza: target.stanza,
        isExtra: target.stanza === "extra_pandabox" || target.stanza === "extra_mondo",
        extraGroup:
          target.stanza === "pandabox" || target.stanza === "extra_pandabox"
            ? "pandabox"
            : target.stanza === "mondo" || target.stanza === "extra_mondo"
              ? "mondo"
              : null,
        pandaforma: body.pandaforma !== undefined ? Boolean(body.pandaforma) : Boolean(found.removed.pandaforma),
        immagine: {
          ...(found.removed.immagine || {}),
          fileNameOriginale: nextTitle
            ? `${nextTitle}.${(found.removed.immagine?.url || "").split(".").pop() || "jpg"}`
            : found.removed.immagine?.fileNameOriginale,
        },
      };

      target.list.push(updatedItem);
      await client.set(REDIS_KEY, db);

      return res.status(200).json({
        message: "Pandaccessorio aggiornato con successo!",
        item: updatedItem,
        ambienti: db.ambienti,
      });
    }

    return res.status(400).json({ message: "Azione non valida" });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
}