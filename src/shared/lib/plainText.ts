/** As it is typed into a search: without case, accents or the Turkish dots. */
export const plainText = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/’/g, "'");
