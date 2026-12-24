import { Redis } from "@upstash/redis";

const REDIS_KEY = "doccelunghe:data";

const SEED_DOCCE = {
  lastShowerDate: null,
};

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

function normalizeDocceData(raw) {
  if (!raw) return { ...SEED_DOCCE };
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : { ...SEED_DOCCE };
    } catch {
      return { ...SEED_DOCCE };
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  return { ...SEED_DOCCE };
}

async function readDocce(client) {
  const raw = await client.get(REDIS_KEY);
  if (raw === null || raw === undefined) {
    await client.set(REDIS_KEY, SEED_DOCCE);
    return { ...SEED_DOCCE };
  }
  return normalizeDocceData(raw);
}

export default async function handler(req, res) {
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const client = getRedis();

    if (req.method === "GET") {
      const docce = await readDocce(client);
      return res.status(200).json({ docce });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const body =
      typeof req.body === "string"
        ? (() => {
            try {
              return JSON.parse(req.body);
            } catch {
              return {};
            }
          })()
        : req.body || {};

    // Sostituzione esplicita opzionale dell'intero oggetto (es. import/migrazione iniziale)
    if (body.action === "set" && body.docce && typeof body.docce === "object" && !Array.isArray(body.docce)) {
      const cleaned = normalizeDocceData(body.docce);
      await client.set(REDIS_KEY, cleaned);
      return res.status(200).json({
        success: true,
        docce: cleaned,
      });
    }

    const docceData = await readDocce(client);

    // Logica di incremento
    const today = new Date();
    const year = String(today.getFullYear());
    const month = String(today.getMonth() + 1);

    if (!docceData[year] || typeof docceData[year] !== "object") {
      docceData[year] = {};
      for (let m = 1; m <= 12; m++) {
        docceData[year][String(m)] = 0;
      }
    }

    docceData[year][month] = (Number(docceData[year][month]) || 0) + 1;
    docceData.lastShowerDate = today.toISOString();

    await client.set(REDIS_KEY, docceData);

    return res.status(200).json({
      success: true,
      year,
      month,
      valore: docceData[year][month],
      lastShowerDate: docceData.lastShowerDate,
      docce: docceData,
    });
  } catch (err) {
    console.error("Errore update_docceAPI:", err);
    return res.status(500).json({ error: err.message || "Errore interno" });
  }
}