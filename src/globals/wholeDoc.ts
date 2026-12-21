import type { GlobalBeforeOperationHook } from 'payload'

// First on every global. Payload trims what a save returns to the caller's `?select=`, and gives that trimmed document to the
// afterChange hooks and stores it as the version. So a check there would miss a field that was left out, and restoring that
// version would lose it. A save therefore ignores `select` and answers with everything; reading still honours it.
export const wholeDoc: GlobalBeforeOperationHook = ({ args, operation }) => (operation === 'update' ? { ...args, select: undefined } : args)
