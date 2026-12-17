/* Builds a .zip file in the browser from a list of {name, blob}. Files are stored, not compressed: the pictures
   it carries (PNG) are already compressed, so storing is fast and costs a weak phone almost nothing. */
(function(root){
  const TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
  function crc32(bytes){let c=0xFFFFFFFF;for(let i=0;i<bytes.length;i++)c=TABLE[(c^bytes[i])&255]^(c>>>8);return (c^0xFFFFFFFF)>>>0;}
  function dosTime(date){return {time:(date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1),date:((Math.max(1980,date.getFullYear())-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate()};}
  async function makeZip(files){
    const encoder=new TextEncoder(),stamp=dosTime(new Date()),local=[],central=[];let offset=0;
    for(const file of files){
      const name=encoder.encode(file.name),data=new Uint8Array(await file.blob.arrayBuffer()),crc=crc32(data);
      const head=new DataView(new ArrayBuffer(30));
      head.setUint32(0,0x04034b50,true);head.setUint16(4,20,true);head.setUint16(6,0x0800,true);head.setUint16(8,0,true);
      head.setUint16(10,stamp.time,true);head.setUint16(12,stamp.date,true);head.setUint32(14,crc,true);
      head.setUint32(18,data.length,true);head.setUint32(22,data.length,true);head.setUint16(26,name.length,true);head.setUint16(28,0,true);
      local.push(new Uint8Array(head.buffer),name,data);
      const entry=new DataView(new ArrayBuffer(46));
      entry.setUint32(0,0x02014b50,true);entry.setUint16(4,20,true);entry.setUint16(6,20,true);entry.setUint16(8,0x0800,true);entry.setUint16(10,0,true);
      entry.setUint16(12,stamp.time,true);entry.setUint16(14,stamp.date,true);entry.setUint32(16,crc,true);
      entry.setUint32(20,data.length,true);entry.setUint32(24,data.length,true);entry.setUint16(28,name.length,true);
      entry.setUint32(42,offset,true);
      central.push(new Uint8Array(entry.buffer),name);
      offset+=30+name.length+data.length;
    }
    const centralSize=central.reduce((n,part)=>n+part.length,0),end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);
    end.setUint32(12,centralSize,true);end.setUint32(16,offset,true);
    return new Blob([...local,...central,new Uint8Array(end.buffer)],{type:'application/zip'});
  }
  root.WarZipMake={makeZip,crc32};
})(typeof window==='undefined'?globalThis:window);
