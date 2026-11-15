/* Zip uploads: a .zip of lobby or match screenshots is opened in the browser and its pictures are used exactly as if
   they had been picked one by one. Only PNG, JPEG and WebP pictures are taken; folders, Mac metadata and hidden
   files are skipped. Ordinary image files pass through unchanged. Zips that need zip64 or unusual compression are
   refused with a plain message. */
(function(root){
  const IMAGE=/\.(png|jpe?g|webp)$/i;
  const MIME={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
  const isZip=file=>/\.zip$/i.test(file.name)||file.type==='application/zip'||file.type==='application/x-zip-compressed';
  const u16=(view,offset)=>view.getUint16(offset,true);
  const u32=(view,offset)=>view.getUint32(offset,true);

  // Reads the central directory (the index at the end of the archive) and returns one record per file.
  function index(bytes){
    const view=new DataView(bytes);
    let end=-1;
    for(let i=bytes.byteLength-22;i>=Math.max(0,bytes.byteLength-65557);i--){if(u32(view,i)===0x06054b50){end=i;break;}}
    if(end<0)throw Error('This file is not a readable zip archive.');
    const count=u16(view,end+10),directory=u32(view,end+16);
    if(directory===0xffffffff||count===0xffff)throw Error('This zip is too large to open here. Split it into smaller zips.');
    const records=[];let p=directory;
    for(let n=0;n<count;n++){
      if(p+46>bytes.byteLength||u32(view,p)!==0x02014b50)throw Error('The zip archive is damaged. Create it again and retry.');
      const method=u16(view,p+10),packed=u32(view,p+20),nameLength=u16(view,p+28),extraLength=u16(view,p+30),commentLength=u16(view,p+32),local=u32(view,p+42);
      const name=new TextDecoder('utf-8').decode(new Uint8Array(bytes,p+46,nameLength));
      records.push({name,method,packed,local});
      p+=46+nameLength+extraLength+commentLength;
    }
    return {view,records};
  }

  // Returns the stored bytes of one file, inflating them when the archive compressed them.
  async function unpack(bytes,view,record){
    const start=record.local+30+u16(view,record.local+26)+u16(view,record.local+28);
    if(start+record.packed>bytes.byteLength)throw Error('The zip archive is damaged. Create it again and retry.');
    const packed=new Uint8Array(bytes,start,record.packed);
    if(record.method===0)return packed;
    if(record.method===8){
      const inflated=new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(inflated).arrayBuffer());
    }
    throw Error('This zip uses a compression that is not supported. Create it again with standard zip compression.');
  }

  // Every file in the list, with each zip replaced by the screenshots inside it (in name order).
  async function expandZipFiles(files){
    const out=[];
    for(const file of files){
      if(!isZip(file)){out.push(file);continue;}
      const bytes=await file.arrayBuffer();
      const {view,records}=index(bytes);
      const pictures=records.filter(r=>!r.name.endsWith('/')&&!/^__MACOSX\//.test(r.name)&&!/(^|\/)\./.test(r.name)&&IMAGE.test(r.name))
        .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
      if(!pictures.length)throw Error(file.name+' has no PNG, JPG or WebP screenshots in it.');
      for(const record of pictures){
        const base=record.name.split('/').pop(),ext=base.split('.').pop().toLowerCase();
        out.push(new File([await unpack(bytes,view,record)],base,{type:MIME[ext]||''}));
      }
    }
    return out;
  }

  if(typeof module!=='undefined'){module.exports={expandZipFiles};return;}
  root.expandZipFiles=expandZipFiles;
})(typeof window==='undefined'?globalThis:window);
