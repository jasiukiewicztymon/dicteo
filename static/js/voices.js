// Choix de la voix utilisée : la préférence de l'utilisateur si le serveur la propose,
// sinon la voix par défaut du serveur, sinon la première de la liste.
export function pickVoice(voices, preferred, fallback) {
  const has = (id) => id != null && voices.some((v) => v.id === id);
  if (has(preferred)) return preferred;
  if (has(fallback)) return fallback;
  return voices[0]?.id ?? null;
}
