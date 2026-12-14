import { handleGoogleGeocode } from '../_lib/handlers.js';

export default async function handler(req, res) {
  return handleGoogleGeocode(req, res);
}
