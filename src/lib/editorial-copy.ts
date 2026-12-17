// Called only after the server authorizes this exact approved revision.
export async function copyApprovedText(text: unknown) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('Texte validé introuvable. Actualisez la liste.')
  }
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    throw new Error('Presse-papiers inaccessible. Sélectionnez le texte validé pour le copier.')
  }
}
