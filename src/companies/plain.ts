// Anybody can type a name in the quote form, and Sales in the company's page. In a question of the browser it must not make
// lines of its own, or turn the words around it.
export const plain = (text: string) => text.replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim()
