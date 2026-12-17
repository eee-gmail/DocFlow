// Let PDF.js request just the CMaps, fallback fonts or decoders a document needs.
// Vite rewrites the URLs at build time, including for deployments under a base path.
const assets = import.meta.glob<string>([
  '../node_modules/pdfjs-dist/cmaps/*.bcmap',
  '../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
  '../node_modules/pdfjs-dist/wasm/*.wasm',
], {query: '?url&no-inline', import: 'default', eager: true})
const folders = {cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm'}

export class PdfAssets {
  async fetch({kind, filename}: {kind: keyof typeof folders; filename: string}) {
    const url = assets['../node_modules/pdfjs-dist/' + folders[kind] + '/' + filename]
    if (!url) throw new Error('未找到 PDF 资源')
    const response = await fetch(url)
    if (!response.ok) throw new Error('无法载入 PDF 资源')
    return new Uint8Array(await response.arrayBuffer())
  }
}
