import deviceModel from './device-model.mjs';

export { default as pumpGroup, PUMP_API_URLS, PUMP_EXTRA_ENTRIES } from './pump.mjs';

export default {
  domain: 'equipment',
  methods: [
    ...deviceModel.methods,
  ],
};
