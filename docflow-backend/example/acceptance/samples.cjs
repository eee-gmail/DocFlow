const fs=require('fs'),crypto=require('crypto')
fs.mkdirSync('samples',{recursive:true})
const big='samples/transfer-2GiB.bin'
if(!fs.existsSync(big)){
const fd=fs.openSync(big,'wx')
for(let i=0;i<2048;i++)fs.writeSync(fd,crypto.createHash('sha256').update('block'+i).digest(),0,32,i*1048576)
fs.ftruncateSync(fd,2**31);fs.closeSync(fd)}
const pdf='samples/pages-512MiB.pdf'
if(!fs.existsSync(pdf)){
const fd=fs.openSync(pdf,'wx'), offsets=[0];let pos=0
function write(x){pos+=fs.writeSync(fd,x)}
function obj(i,x){offsets[i]=pos;write(i+' 0 obj\n'+x+'\nendobj\n')}
write('%PDF-1.7\n')
obj(1,'<< /Type /Catalog /Pages 2 0 R >>')
obj(2,'<< /Type /Pages /Count 512 /Kids ['+Array.from({length:512},(_,i)=>(4+i*3)+' 0 R').join(' ')+'] >>')
obj(3,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
for(let i=0;i<512;i++){
const n=4+i*3
obj(n,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 760] /Resources << /Font << /F 3 0 R >> /XObject << /Im '+(n+2)+' 0 R >> >> /Contents '+(n+1)+' 0 R >>')
const c='BT /F 26 Tf 40 680 Td (Docflow   /   Range test   /   Page '+(i+1)+' of 512) Tj ET\nq 520 0 0 520 40 90 cm /Im Do Q'
obj(n+1,'<< /Length '+c.length+' >>\nstream\n'+c+'\nendstream')
offsets[n+2]=pos;write((n+2)+' 0 obj\n<< /Type /XObject /Subtype /Image /Width 1024 /Height 1024 /BitsPerComponent 8 /ColorSpace /DeviceGray /Length 1048576 >>\nstream\n')
const data=Buffer.alloc(1048576)
for(let j=0;j<data.length;j++)data[j]=((j%1024)^(j>>10))+i
write(data);write('\nendstream\nendobj\n')
}
const start=pos
write('xref\n0 '+offsets.length+'\n0000000000 65535 f \n')
for(const x of offsets.slice(1))write(String(x).padStart(10,'0')+' 00000 n \n')
write('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n')
fs.closeSync(fd)}
for(const f of [big,pdf])console.log(f,fs.statSync(f).size)
