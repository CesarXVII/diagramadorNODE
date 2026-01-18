// src/routes/ai.js
const express = require("express");
const { Pool } = require("pg");
const { z } = require("zod");
const OpenAI = require("openai");
const multer = require("multer");

const router = express.Router();

// ---------- Multer (solo imágenes) ----------
const upload = multer({
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
  fileFilter: (_req, file, cb) => {
    const ok = /image\/(png|jpe?g|webp)/i.test(file.mimetype);
    if (!ok) return cb(new Error("unsupported_media_type"));
    cb(null, true);
  },
});

// ---------- PG ----------
const pool = new Pool({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE,
  ssl: /^(true|1)$/i.test(process.env.PGSSL || "false")
    ? { rejectUnauthorized: false }
    : false,
});

// ---------- OpenAI ----------
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// ---------- helpers ----------
/**
 * Estructura de respuesta que el frontend espera:
 *   { ops: [ {type:'add_classes'|...}, ... ] }
 *  Nuevos tipos soportados:
 *   - delete_classes: { names: string[] }
 *   - delete_attributes: { className: string, attributes: string[] }
 */
const OpsSchema = z.object({
  ops: z.array(z.object({
    type: z.enum(["add_classes", "relate", "delete_classes", "delete_attributes"]),
    // add/update
    classes: z.array(z.object({
      name: z.string().min(1),
      stereotype: z.string().optional(),
      abstract: z.boolean().optional(),
      attributes: z.array(z.object({
        name: z.string().min(1),
        type: z.string().default("string"),
        nullable: z.boolean().default(true),
      })).default([]),
      operations: z.array(z.any()).default([]),
      loc: z.string().optional(),
      size: z.string().optional(),
    })).optional(),
    relations: z.array(z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      type: z.enum([
        "association", "aggregation", "composition",
        "generalization", "realization", "dependency",
      ]).default("association"),
      fromMultiplicity: z.string().optional(),
      toMultiplicity: z.string().optional(),
    })).optional(),
    // delete_classes
    names: z.array(z.string()).optional(),
    // delete_attributes
    className: z.string().optional(),
    attributes: z.array(z.string()).optional(),
  })).default([]),
});

// Extrae el primer bloque JSON válido de un texto
function pickJson(text = "{}") {
  try { return JSON.parse(text); } catch {}
  const m = String(text).match(/\{[\s\S]*\}$/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return {};
}

// nodes/edges -> GraphLinksModel
function toGoModel({ nodes = [], edges = [] }) {
  const nodeDataArray = nodes.map((n, i) => ({
    key: n?.key ?? n?.name ?? `N${i + 1}`,
    category: "class",
    name: n?.name ?? `Clase${i + 1}`,
    attributes: Array.isArray(n?.attributes) ? n.attributes : [],
    operations: Array.isArray(n?.operations) ? n.operations : [],
    loc:
      typeof n?.x === "number" && typeof n?.y === "number"
        ? `${n.x} ${n.y}`
        : undefined,
  }));

  const linkDataArray = edges.map((e, i) => ({
    key: e?.key ?? `L${i + 1}`,
    from: e?.from,
    to: e?.to,
    category: e?.category || "association",
    fromMultiplicity: e?.mFrom || e?.fromMultiplicity || "",
    toMultiplicity: e?.mTo || e?.toMultiplicity || "",
    label: e?.label || "",
  }));

  return {
    class: "go.GraphLinksModel",
    nodeKeyProperty: "key",
    linkKeyProperty: "key",
    linkCategoryProperty: "category",
    nodeDataArray,
    linkDataArray,
  };
}

// ==========================================================
//  IA desde IMAGEN
//  POST /api/ai/diagram/from-image  (form-data: image)
// ==========================================================
router.post("/diagram/from-image", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "missing_image" });
    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({ error: "OPENAI_API_KEY not set" });
    }

    const b64 = req.file.buffer.toString("base64");
    const dataUrl = `data:${req.file.mimetype};base64,${b64}`;

    const modelName = process.env.OPENAI_VISION_MODEL || "gpt-4o"; // visión

    const sys =
      "Eres un extractor de diagramas UML. Devuelve SOLO JSON válido con la forma {nodes:[{name,attributes:[{name,type}],operations:[]}],edges:[{from,to,type,mFrom,mTo,label}]}.";

    const userText =
      "Extrae TODAS las clases (name) con sus atributos (name y type) y TODAS las relaciones (type=association|composition|generalization; multiplicidades mFrom/mTo) de la imagen. Usa exactamente los nombres que aparecen.";

    const completion = await openai.chat.completions.create({
      model: modelName,
      temperature: 0.1,
      max_tokens: 1500,
      messages: [
        { role: "system", content: sys },
        {
          role: "user",
          content: [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    });

    // --- Parse robusto del JSON devuelto ---
    let text = completion?.choices?.[0]?.message?.content || "{}";
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      const m = String(text).match(/\{[\s\S]*\}/);
      parsed = m ? JSON.parse(m[0]) : {};
    }

    // Normaliza atributos “nombre: tipo” -> {name, type}
    const normAttrs = (arr) =>
      (Array.isArray(arr) ? arr : [])
        .map((a) => {
          if (a && typeof a === "object") return a;
          const s = String(a || "").trim();
          const [name, type] = s.split(":").map((t) => t.trim());
          return name ? { name, type: type || "string" } : null;
        })
        .filter(Boolean);

    // Transforma a GoJS GraphLinksModel y da posiciones
    const toGoModel = ({ nodes = [], edges = [] }) => {
      const nodeDataArray = nodes.map((n, i) => ({
        key: n?.name || `C${i + 1}`,
        category: "class",
        name: n?.name || `Clase${i + 1}`,
        attributes: normAttrs(n?.attributes),
        operations: Array.isArray(n?.operations) ? n.operations : [],
        loc: `${120 + (i % 3) * 300} ${120 + Math.floor(i / 3) * 200}`,
      }));

      const linkDataArray = (edges || [])
        .filter((e) => e?.from && e?.to)
        .map((e, i) => ({
          key: e?.key || `L${i + 1}`,
          from: e.from,
          to: e.to,
          category: e.type || "association",
          fromMultiplicity: e.mFrom || e.fromMultiplicity || "",
          toMultiplicity: e.mTo || e.toMultiplicity || "",
          label: e.label || "",
        }));

      return {
        class: "go.GraphLinksModel",
        nodeKeyProperty: "key",
        linkKeyProperty: "key",
        linkCategoryProperty: "category",
        nodeDataArray,
        linkDataArray,
      };
    };

    const model = toGoModel(parsed || {});
    return res.json({ model });
  } catch (e) {
    console.error("[/api/ai/diagram/from-image] error:", e);
    return res
      .status(500)
      .json({ error: e?.message || "vision_failed" });
  }
});


// ==========================================================
//  IA por TEXTO (function-calling)
//  POST /api/ai/diagram/act
// ==========================================================
router.post("/diagram/act", async (req, res) => {
  const { diagramId, projectId, userId } = req.body || {};
  const message = req.body?.message || req.body?.prompt; // admite message|prompt
  if (!diagramId || !message)
    return res.status(400).json({ error: "missing params" });

  let client;
  let aiRunId = null;

  try {
    client = await pool.connect();

    const ins = await client.query(
      `INSERT INTO ai_runs (project_id, diagram_id, user_id, action, prompt, status)
       VALUES ($1,$2,$3,'act',$4,'ok') RETURNING id`,
      [projectId ?? null, diagramId, userId ?? null, message]
    );
    aiRunId = ins.rows[0].id;

    const system = `Eres un asistente de modelado UML para un lienzo GoJS.
- Responde SOLO usando tools (function calling).
- Si el usuario pide clases y relaciones, llama a ambas funciones.
- Si el usuario pide eliminar clases o atributos, utiliza las funciones de borrado.
- NO devuelvas texto libre.`;

    const modelName = process.env.OPENAI_MODEL || "gpt-4o-mini";
    const t0 = Date.now();

    const completion = await openai.chat.completions.create({
      model: modelName,
      temperature: 0.2,
      messages: [
        { role: "system", content: system },
        { role: "user", content: message },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "add_classes",
            description: "Crear/actualizar clases con atributos.",
            parameters: {
              type: "object",
              properties: {
                classes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string" },
                      stereotype: { type: "string" },
                      abstract: { type: "boolean" },
                      attributes: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            name: { type: "string" },
                            type: { type: "string" },
                            nullable: { type: "boolean" },
                          },
                          required: ["name"],
                        },
                      },
                    },
                    required: ["name"],
                  },
                },
              },
              required: ["classes"],
            },
          },
        },
        {
          type: "function",
          function: {
            name: "relate",
            description: "Relacionar clases con multiplicidad.",
            parameters: {
              type: "object",
              properties: {
                relations: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      from: { type: "string" },
                      to: { type: "string" },
                      type: {
                        type: "string",
                        enum: [
                          "association", "aggregation", "composition",
                          "generalization", "realization", "dependency",
                        ],
                      },
                      fromMultiplicity: { type: "string" },
                      toMultiplicity: { type: "string" },
                    },
                    required: ["from", "to"],
                  },
                },
              },
              required: ["relations"],
            },
          },
        },
        // === NUEVO: eliminar clases
        {
          type: "function",
          function: {
            name: "delete_classes",
            description: "Elimina una o varias clases del diagrama y todas sus relaciones.",
            parameters: {
              type: "object",
              properties: {
                names: {
                  description: "Lista de nombres de clases a eliminar.",
                  type: "array",
                  items: { type: "string" }
                },
                // Acepta alias comunes para robustez del LLM
                name: { type: "string" },
                classes: {
                  type: "array",
                  items: { type: "string" }
                }
              }
            }
          }
        },
        // === NUEVO: eliminar atributos
        {
          type: "function",
          function: {
            name: "delete_attributes",
            description: "Elimina atributos de una clase específica.",
            parameters: {
              type: "object",
              properties: {
                className: { type: "string", description: "Nombre de la clase objetivo." },
                attributes: {
                  type: "array",
                  description: "Lista de nombres de atributos a eliminar.",
                  items: { type: "string" }
                }
              },
              required: ["className", "attributes"]
            }
          }
        }
      ],
      tool_choice: "auto",
    });

    const latency = Date.now() - t0;

    // --- Construcción de ops a partir de tool_calls ---
    const calls = completion.choices?.[0]?.message?.tool_calls || [];
    const ops = [];

    for (const c of calls) {
      const name = c.function?.name;
      let args = {};
      try { args = JSON.parse(c.function?.arguments || "{}"); } catch {}

      if (name === "add_classes" && Array.isArray(args.classes)) {
        ops.push({ type: "add_classes", classes: args.classes });
      }

      if (name === "relate" && Array.isArray(args.relations)) {
        ops.push({ type: "relate", relations: args.relations });
      }

      if (name === "delete_classes") {
        // normaliza a names[]
        let names = [];
        if (Array.isArray(args.names)) names = args.names;
        else if (Array.isArray(args.classes)) names = args.classes;
        else if (typeof args.name === "string") names = [args.name];
        names = names.filter((s) => typeof s === "string" && s.trim().length > 0);
        if (names.length) ops.push({ type: "delete_classes", names });
      }

      if (name === "delete_attributes") {
        const className = typeof args.className === "string" ? args.className.trim() : "";
        const attributes = (Array.isArray(args.attributes) ? args.attributes : []).filter(
          (s) => typeof s === "string" && s.trim().length > 0
        );
        if (className && attributes.length) {
          ops.push({ type: "delete_attributes", className, attributes });
        }
      }
    }

    // --- Validación Zod (incluye los nuevos tipos) ---
    const parsed = OpsSchema.safeParse({ ops });
    if (!parsed.success) {
      await client.query(
        `UPDATE ai_runs SET status='error', error_msg='invalid ops', output_json=$1 WHERE id=$2`,
        [JSON.stringify({ ops }), aiRunId]
      );
      return res.status(400).json({ error: "invalid ops" });
    }

    await client.query(
      `UPDATE ai_runs
         SET output_json=$1, provider='openai', model=$2, latency_ms=$3, status='ok'
       WHERE id=$4`,
      [JSON.stringify(parsed.data), modelName, latency, aiRunId]
    );

    return res.json({ aiRunId, ...parsed.data });
  } catch (e) {
    console.error("[/api/ai/diagram/act] Error:", e);
    if (client && aiRunId) {
      try {
        await client.query(
          `UPDATE ai_runs SET status='error', error_msg=$1 WHERE id=$2`,
          [String(e?.message || e), aiRunId]
        );
      } catch {}
    }
    return res.status(500).json({ error: e?.message || "LLM/DB error" });
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
