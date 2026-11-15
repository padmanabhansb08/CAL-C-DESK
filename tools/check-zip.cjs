// Zip uploads: screenshots inside a .zip are read as individual pictures. Builds real archives in memory.
const assert=require('node:assert/strict'),zlib=require('node:zlib');
const {expandZipFiles}=require('../public/zip-files.js');

// A minimal zip writer: each entry is stored (method 0) or deflated (method 8). CRCs are not checked by the reader.
function zip(entries){
  const locals=[],centrals=[];let offset=0;
  for(const {name,data,store}of entries){
    const body=store?data:zlib.deflateRawSync(data),method=store?0:8,nameBuf=Buffer.from(name,'utf8');
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(method,8);local.writeUInt32LE(body.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(nameBuf.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(method,10);central.writeUInt32LE(body.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(nameBuf.length,28);central.writeUInt32LE(offset,42);
    locals.push(local,nameBuf,body);centrals.push(central,nameBuf);offset+=30+nameBuf.length+body.length;
  }
  const dir=Buffer.concat(centrals);
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,dir,end]);
}
const file=(name,buffer,type='application/zip')=>new File([buffer],name,{type});
const png=(seed)=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from('screenshot '+seed)]);
const jpg=Buffer.concat([Buffer.from('ffd8ffe000104a46','hex'),Buffer.from('lobby')]);

(async()=>{
  // A match: deflated PNGs, one stored JPEG, a folder entry, Mac metadata and a hidden file, out of order.
  const archive=zip([
    {name:'match/Screenshot 3.png',data:png(3)},
    {name:'match/',data:Buffer.alloc(0),store:true},
    {name:'__MACOSX/match/._Screenshot 3.png',data:Buffer.from('junk')},
    {name:'match/.DS_Store',data:Buffer.from('junk')},
    {name:'match/Screenshot 1.png',data:png(1)},
    {name:'match/notes.txt',data:Buffer.from('not a picture')},
    {name:'match/Lobby 2.jpg',data:jpg,store:true},
  ]);
  const out=await expandZipFiles([file('match.zip',archive)]);
  assert.deepEqual(out.map(f=>f.name),['Lobby 2.jpg','Screenshot 1.png','Screenshot 3.png'],'pictures only, in name order, no folders, metadata or hidden files');
  assert.deepEqual(out.map(f=>f.type),['image/jpeg','image/png','image/png']);
  assert.deepEqual(Buffer.from(await out[1].arrayBuffer()),png(1),'deflated picture comes back byte for byte');
  assert.deepEqual(Buffer.from(await out[0].arrayBuffer()),jpg,'stored picture comes back byte for byte');

  // Plain images pass through untouched, next to a zip.
  const loose=file('loose.png',png(9),'image/png');
  const mixed=await expandZipFiles([loose,file('more.zip',zip([{name:'a.webp',data:Buffer.from('webp-bytes')}]))]);
  assert.equal(mixed[0],loose);assert.equal(mixed[1].name,'a.webp');assert.equal(mixed[1].type,'image/webp');

  // Refusals with plain messages.
  await assert.rejects(expandZipFiles([file('empty.zip',zip([{name:'readme.txt',data:Buffer.from('x')}]))]),/no PNG, JPG or WebP/);
  await assert.rejects(expandZipFiles([file('broken.zip',Buffer.from('not a zip at all'))]),/not a readable zip/);
  const damaged=zip([{name:'a.png',data:png(1)}]);damaged.writeUInt32LE(0x11111111,damaged.indexOf(Buffer.from('504b0102','hex')));
  await assert.rejects(expandZipFiles([file('damaged.zip',damaged)]),/damaged/);
  console.log('PASS: zip screenshots read one by one (deflated and stored), folders, metadata and hidden files skipped, plain images unchanged, clear refusals for empty or damaged zips.');
})().catch(error=>{console.error(error);process.exitCode=1;});
