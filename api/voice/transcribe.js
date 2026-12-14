import { handleVoiceTranscribe } from '../_lib/handlers.js';

export default async function handler(req, res) {
  return handleVoiceTranscribe(req, res);
}
