import crypto from "crypto";

export default async function handler(req, res) {
  // Configurazione CORS speculare agli altri endpoint
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ message: "Metodo non consentito" });
  }

  try {
    const { sezione, imageB64, mimeType } = req.body || {};

    const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || "qq5jzhsp";
    const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY;
    const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET;

    if (!CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
      throw new Error(
        "Configurazione Cloudinary (CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET) mancante in Vercel."
      );
    }

    if (!sezione || !imageB64) {
      throw new Error("Dati mancanti: sezione o immagine non forniti dal client.");
    }

    // Mappatura cartelle Cloudinary, prefissi e formati in base alla sezione
    const configMap = {
      sticker: {
        folder: "SbatuffoBlog/pandosita/img/sticker",
        prefix: "sticker",
        ext: "webp",
        resourceType: "image",
      },
      gif: {
        folder: "SbatuffoBlog/pandosita/img/gif",
        prefix: "pandagif",
        ext: "gif",
        resourceType: "image",
      },
      sbatuffolart: {
        folder: "SbatuffoBlog/pandosita/img/sbatuffolart",
        prefix: "sbatuffolart",
        ext: "jpg",
        resourceType: "image",
      },
      sbatuffolai: {
        folder: "SbatuffoBlog/pandosita/img/sbatuffolAI",
        prefix: "sbatuffolai",
        ext: "jpg",
        resourceType: "image",
      },
      lulu: {
        folder: "SbatuffoBlog/pandosita/img/lulu",
        prefix: "lulu",
        ext: "jpg",
        resourceType: "image",
      },
      sfigatini: {
        folder: "SbatuffoBlog/pandosita/img/sfigatini",
        prefix: "sfigatini",
        ext: "jpg",
        resourceType: "image",
      },
    };

    const configTarget = configMap[sezione];
    if (!configTarget) {
      throw new Error(`Sezione non riconosciuta: ${sezione}`);
    }

    // Supporto MP4 solo per la sezione GIF, mantenendo il comportamento attuale per il resto
    const isMp4 = sezione === "gif" && mimeType === "video/mp4";
    const ext = isMp4 ? "mp4" : configTarget.ext;
    const resourceType = isMp4 ? "video" : configTarget.resourceType;

    // Normalizza base64 se per caso arriva con prefisso data:...;base64,
    const rawBase64 = String(imageB64).includes(",")
      ? String(imageB64).split(",").pop()
      : String(imageB64);

    // ==========================================
    // STEP 1: TROVA L'ULTIMO INDICE SU CLOUDINARY
    // ==========================================
    const authHeader =
      "Basic " + Buffer.from(`${CLOUDINARY_API_KEY}:${CLOUDINARY_API_SECRET}`).toString("base64");

    const expr = encodeURIComponent(`asset_folder="${configTarget.folder}"`);
    const searchRes = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/resources/search?expression=${expr}&max_results=500`,
      {
        headers: {
          Authorization: authHeader,
        },
      }
    );

    let nextIndex = 1;

    if (searchRes.ok) {
      const searchData = await searchRes.json();
      const regex = new RegExp(`^${configTarget.prefix}_(\\d+)$`, "i");
      let maxIndex = 0;

      for (const item of searchData.resources || []) {
        const lastSegment = (item.display_name || item.public_id || "").split("/").pop() || "";
        const baseName = lastSegment.replace(/\.[a-z0-9]+$/i, "");
        const match = baseName.match(regex);
        if (match) {
          const num = parseInt(match[1], 10);
          if (num > maxIndex) {
            maxIndex = num;
          }
        }
      }
      nextIndex = maxIndex + 1;
    } else {
      const errText = await searchRes.text();
      throw new Error(`Errore nel recupero cartella Cloudinary ${configTarget.folder}: ${errText}`);
    }

    // ==========================================
    // STEP 2: UPLOAD FIRMATO SU CLOUDINARY
    // ==========================================
    const publicId = `${configTarget.prefix}_${nextIndex}`;
    const cleanFileName = `${publicId}.${ext}`;
    const timestamp = Math.floor(Date.now() / 1000);

    // NOTA: se usi Dynamic Folder Mode / asset_folder, firma esattamente i parametri inviati
    const paramsToSign = {
      asset_folder: configTarget.folder,
      overwrite: "false",
      public_id: publicId,
      timestamp: String(timestamp),
    };

    const signaturePayload =
      Object.keys(paramsToSign)
        .sort()
        .map((k) => `${k}=${paramsToSign[k]}`)
        .join("&") + CLOUDINARY_API_SECRET;

    const signature = crypto.createHash("sha1").update(signaturePayload).digest("hex");

    const safeMime = mimeType || (ext === "mp4" ? "video/mp4" : `image/${ext}`);
    const uploadRes = await fetch(
      `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/${resourceType}/upload`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          file: `data:${safeMime};base64,${rawBase64}`,
          api_key: CLOUDINARY_API_KEY,
          timestamp,
          signature,
          asset_folder: configTarget.folder,
          public_id: publicId,
          overwrite: false,
        }),
      }
    );

    const uploadData = await uploadRes.json();
    if (!uploadRes.ok) {
      const msg = uploadData?.error?.message || JSON.stringify(uploadData);
      throw new Error(`Errore caricamento immagine su Cloudinary: ${msg}`);
    }

    return res.status(200).json({
      message: "Immagine salvata con successo!",
      fileName: cleanFileName,
      publicId: uploadData.public_id,
      url: uploadData.secure_url,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
}