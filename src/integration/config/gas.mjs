const text = (value) => String(value ?? '').trim();

export function gasServiceEnvironment(config = {}) {
  const external = text(config.gasExternalQueryUrl);
  const prediction = text(config.gasPredictionServiceUrl);
  const genericPrediction = text(config.predictionServiceUrl);
  return {
    ...(external ? { GAS_EXTERNAL_QUERY_URL: external } : {}),
    ...(prediction ? { GAS_PREDICTION_SERVICE_URL: prediction } : {}),
    ...(genericPrediction ? { PREDICTION_SERVICE_URL: genericPrediction } : {}),
  };
}
