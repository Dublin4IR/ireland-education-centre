// How a date is shown and typed on the staff screens. Apart from dates.ts, which the browser does not need.
export const HOW_DATE = 'Type the date like this: 25 Jun 2027.'
export const DATE_EXAMPLE = 'e.g. 25 Jun 2027'

// The first is the way a date is shown, the others are taken too. Day first, and read strictly: anything else is refused,
// not guessed.
const dateFormat = ['d MMM yyyy', 'dd MMM yyyy', 'd MMMM yyyy', 'dd MMMM yyyy', 'd/M/yyyy', 'dd/MM/yyyy', 'd.M.yyyy', 'dd.MM.yyyy', 'd-M-yyyy', 'dd-MM-yyyy', 'yyyy-MM-dd']
export const DATE_FORMAT = { displayFormat: dateFormat[0], overrides: { dateFormat, strictParsing: true } }
