/**
 * Text from a repo or registry (file names, reasons, names) made safe to print: every C0/C1 control character
 * becomes a visible \xNN, so a name can't move the cursor, retitle the terminal or hide text, and stays distinct.
 */
export const printable = (s: string): string =>
  s.replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

/** printable, keeping line breaks. */
export const printableLines = (s: string): string => s.split('\n').map(printable).join('\n');
