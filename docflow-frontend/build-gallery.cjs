const fs=require('fs'),build=require('esbuild').buildSync
const js=build({entryPoints:['gallery-demo.jsx'],bundle:true,write:false,minify:true,jsx:'automatic',external:['pdfjs-dist','pdfjs-dist/*'],define:{'import.meta.env':'{}'}}).outputFiles[0].text
const css=['styles','studio'].map(x=>fs.readFileSync('src/'+x+'.css','utf8').replace(/^\uFEFF/,'')).join('\n')
fs.writeFileSync('../底稿智传界面预览.html','<!doctype html><html lang=zh-CN><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>底稿智传 · 交互样张</title><style>'+css+'</style><div id=root></div><script>'+js.replaceAll('</script','<\\/script')+'</script></html>')
