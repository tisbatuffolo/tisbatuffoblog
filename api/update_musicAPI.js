import { Redis } from "@upstash/redis";

const REDIS_KEY = "pandamusic:playlists";

const SEED_PLAYLISTS = [
  {
    nome: "Max & 883",
    descrizione: "Gli indimenticabili anni '90!",
    linkSpotify: "https://open.spotify.com/playlist/3dgqd306fvGaDcXHpXqHT2",
    uriSpotify: "spotify:playlist:3dgqd306fvGaDcXHpXqHT2",
    stile: {
      classe: "cover-883",
      color: "#0000ff",
    },
  },
  {
    nome: "Cartoni",
    descrizione: "Le mitiche sigle dell'infanzia!",
    linkSpotify: "https://open.spotify.com/playlist/3TKGHXuOMWHMWWKusfxsFA",
    uriSpotify: "spotify:playlist:3TKGHXuOMWHMWWKusfxsFA",
    stile: {
      classe: "cover-cartoni",
      color: "#ff4757",
    },
  },
  {
    nome: "Gem Boy",
    descrizione: "Una grande Orgia Cartoons!!",
    linkSpotify: "https://open.spotify.com/playlist/2CPUQPeOuoIH6X5p8bWlsy",
    uriSpotify: "spotify:playlist:2CPUQPeOuoIH6X5p8bWlsy",
    stile: {
      classe: "cover-gemboy",
      color: "#b8af00",
    },
  },
  {
    nome: "Vasco",
    descrizione: "Una vita spericolata!",
    linkSpotify: "https://open.spotify.com/playlist/2umIRuVheQRZrnOYlhy79M",
    uriSpotify: "spotify:playlist:2umIRuVheQRZrnOYlhy79M",
    stile: {
      classe: "cover-vasco",
      color: "#004f2a",
    },
  },
  {
    nome: "PlayMare 2024",
    descrizione: "Estate 2024!",
    linkSpotify:
      "https://music.amazon.it/user-playlists/5ccfd3e9b465490fa800e81678124016itit?ref=dm_sh_p1XwC0mL2Jg9krkaKXBxSCd4O",
    uriSpotify:
      "https://music.amazon.it/user-playlists/5ccfd3e9b465490fa800e81678124016itit?ref=dm_sh_p1XwC0mL2Jg9krkaKXBxSCd4O",
    stile: {
      classe: "cover-random1",
      color: "#043669",
    },
  },
  {
    nome: "ScroccaCibo",
    descrizione: "Canzoni da sagra",
    linkSpotify:
      "https://open.spotify.com/playlist/1V0oJNF5cQl6VFSbEmfaH6?si=0VXhaXw-T9GcXwp_ydeOqw&utm_source=copy-link&pi=9yHP3pI4RJCYO&sci=spotify%3Acard-config%3A76kwTMJjduaTVSblQmel6S",
    uriSpotify: "spotify:playlist:1V0oJNF5cQl6VFSbEmfaH6",
    stile: {
      classe: "cover-random3",
      color: "#16d2d9",
    },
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

async function readPlaylists(client) {
  const raw = await client.get(REDIS_KEY);
  if (raw === null || raw === undefined) {
    await client.set(REDIS_KEY, SEED_PLAYLISTS);
    return SEED_PLAYLISTS;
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
      const playlists = await readPlaylists(client);
      return res.status(200).json({ playlists });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ message: "Metodo non consentito" });
    }

    const playlists = req.body;
    if (!Array.isArray(playlists)) {
      return res.status(400).json({ message: "Formato playlist non valido (atteso un array)." });
    }

    await client.set(REDIS_KEY, playlists);

    return res.status(200).json({
      message: "Playlist aggiornate con successo!",
      playlists,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: error.message || "Errore interno" });
  }
}