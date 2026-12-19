// Builds the web frames of Grey (idle, talk, sleep) from the PNG avatar in brand/. Run: node scripts/make-character.mjs
import { createRequire } from 'node:module'; import { mkdirSync, statSync } from 'node:fs';
const sharp = createRequire('F:/Projects/Content Creation/Grey Signal/cloudflare/package.json')('sharp');
const B = 'F:/Projects/Content Creation/Grey Signal/brand/', O = 'F:/Projects/Content Creation/Grey Signal/site/assets/grey/';
mkdirSync(O, { recursive: true });
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1560" height="900" viewBox="0 0 1560 900"><defs>
<linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b97f60"/><stop offset=".45" stop-color="#cf9470"/><stop offset="1" stop-color="#c68b69"/></linearGradient>
<linearGradient id="l" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#93634a"/><stop offset=".5" stop-color="#b27c5d"/><stop offset="1" stop-color="#a87356"/></linearGradient>
<filter id="b"><feGaussianBlur stdDeviation="3"/></filter></defs>
<path filter="url(#b)" fill="url(#r)" d="M852 452C890 372 1000 292 1110 270C1180 260 1245 270 1296 290C1262 352 1190 412 1100 432C1010 448 930 452 852 452Z"/>
<path filter="url(#b)" fill="url(#l)" d="M150 692C196 620 286 545 390 530C440 526 494 548 526 576C486 616 420 656 340 678C280 692 210 700 150 692Z"/>
<path fill="none" stroke="#8a5640" stroke-width="5" stroke-linecap="round" opacity=".75" d="M900 382C960 325 1060 288 1160 284"/>
<path fill="none" stroke="#6f4634" stroke-width="5" stroke-linecap="round" opacity=".7" d="M214 628C270 580 350 552 440 556"/>
<path fill="#1b1210" d="M856 446C940 462 1060 446 1130 410C1190 380 1240 330 1292 286C1256 352 1200 408 1130 436C1050 464 930 470 856 446Z"/>
<path fill="#1b1210" d="M158 688C240 690 330 676 400 644C450 620 490 594 522 574C492 616 450 650 400 672C330 700 230 708 158 688Z"/>
<g stroke="#1b1210" stroke-width="5" stroke-linecap="round" fill="none"><path d="M1000 458q-4 16-14 26M1050 452q0 18-8 30M1100 438q6 16 2 32M1150 416q10 14 10 30M1195 388q14 10 18 26M1235 350q16 8 24 20"/><path d="M220 698q-12 10-26 14M265 698q-8 14-20 20M315 688q-4 14-12 24M365 674q0 14-6 24"/></g></svg>`;
const lids = await sharp(Buffer.from(svg)).resize(260, 150).png().toBuffer();
const closed = B + 'PNG Mouth closed.png', open = B + 'PNG Mouth Open.png';
const asleep = await sharp(closed).composite([{ input: lids, left: 380, top: 200 }]).png().toBuffer();
// stray red specks sit in the cut-out's outer edge; trim one pixel-thin column on the right
const out = async (src, n) => { const f = O + n + '.webp'; await sharp(src).resize(620).webp({ quality: 80, alphaQuality: 85, effort: 6 }).toFile(f); console.log(n, Math.round(statSync(f).size / 1024) + ' KB'); };
await out(closed, 'idle'); await out(open, 'talk'); await out(asleep, 'sleep');
