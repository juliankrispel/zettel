// The chrome template's hole delimiters (private-use codepoints — never in content). Kept in
// their own node-free module so the browser bundle can import render.ts without dragging in
// extract.ts's CLI (node:fs/path).
export const C_OPEN = String.fromCharCode(0xf700), C_CLOSE = String.fromCharCode(0xf701); // content-hole
export const D_OPEN = String.fromCharCode(0xf702), D_CLOSE = String.fromCharCode(0xf703); // derivation-hole
