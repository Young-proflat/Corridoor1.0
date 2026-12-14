import { handleNominatimSearch } from '../_lib/handlers.js';

export default async function handler(req, res) {
  return handleNominatimSearch(req, res);
}
