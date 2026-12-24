import { Redis } from "@upstash/redis";

const REDIS_KEY = "pandagenda:events";
const SEED_EVENTS = {};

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

function normalizeEventsObject(raw) {
  if (!raw) return {};
  let parsed = raw;

  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }

  const normalized = {};
  for (const [dateKey, value] of Object.entries(parsed)) {
    if (Array.isArray(value)) {
      normalized[dateKey] = value;
    } else if (value && typeof value === "object") {
      normalized[dateKey] = [value];
    }
  }
  return normalized;
}

async function readEvents(client) {
  const raw = await client.get(REDIS_KEY);
  if (raw === null || raw === undefined) {
    await client.set(REDIS_KEY, SEED_EVENTS);
    return { ...SEED_EVENTS };
  }
  return normalizeEventsObject(raw);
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
      const events = await readEvents(client);
      return res.status(200).json({ events });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ message: "Metodo non consentito" });
    }

    const body =
      typeof req.body === "string"
        ? (() => {
            try {
              return JSON.parse(req.body);
            } catch {
              return null;
            }
          })()
        : req.body;

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ message: "Formato agenda non valido (atteso un oggetto)." });
    }

    const candidateEvents =
      body.action === "set" && body.events && typeof body.events === "object" && !Array.isArray(body.events)
        ? body.events
        : body;

    const normalizedEvents = normalizeEventsObject(candidateEvents);
    await client.set(REDIS_KEY, normalizedEvents);

    return res.status(200).json({
      message: "Salvataggio completato con successo!",
      events: normalizedEvents,
    });
  } catch (error) {
    console.error("Errore update_agendaAPI:", error);
    return res.status(500).json({ error: error.message || "Errore interno" });
  }
}