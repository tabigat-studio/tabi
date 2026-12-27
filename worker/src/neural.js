// Read-only status helpers for the isolated Tabi Neural Core metadata database.
const TABLES = [
  "neural_corpora",
  "neural_speakers",
  "neural_utterances",
  "neural_training_runs",
  "neural_model_versions",
  "neural_evaluations",
  "neural_tokenizer_versions",
];

export async function getNeuralCoreStatus(db) {
  if (!db) {
    return {
      configured: false,
      state: "not_configured",
      message: "NEURAL_DB binding is not available. Deploy the reviewed Worker configuration first.",
    };
  }
  try {
    const rows = await Promise.all(TABLES.map(async (table) => {
      const result = await db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first();
      return [table, Number(result?.count || 0)];
    }));
    const counts = Object.fromEntries(rows);
    return {
      configured: true,
      state: "metadata_ready",
      modelTrained: counts.neural_model_versions > 0,
      counts,
      trainingBackend: "not_configured",
      artifactStorage: "not_configured",
      note: "This database stores manifests and experiment metadata only. It does not train models or store model weights/audio.",
    };
  } catch {
    return {
      configured: true,
      state: "schema_unavailable",
      message: "Neural Core tables are not available. Apply the Neural Core D1 schema before using this endpoint.",
    };
  }
}
