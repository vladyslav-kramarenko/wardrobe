import {AppError} from './store.mjs';
import {secureHeaders} from './security.mjs';
export const MAX_PHOTO=4*1024*1024;
export const mediaKey=i=>'items/'+i.wardrobe_id+'/'+i.id;
export async function limitedBody(request,max){
 const length=Number(request.headers.get('content-length')||0);
 if(length>max)throw new AppError(413,'Request too large');
 const reader=request.body?.getReader();
 if(!reader)return new Uint8Array();
 let total=0, chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max){await reader.cancel();throw new AppError(413,'Request too large');}chunks.push(value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
export async function limitedForm(request,max=16000){
 const bytes=await limitedBody(request,max);
 try{return await new Response(bytes,{headers:{'content-type':request.headers.get('content-type')||''}}).formData();}catch{throw new AppError(400,'Invalid form');}
}
function typeOf(bytes){
 const match=(start,values)=>values.every((v,i)=>bytes[start+i]===v);
 if(match(0,[0xff,0xd8,0xff])&&match(bytes.length-2,[0xff,0xd9]))return 'image/jpeg';
 if(match(0,[137,80,78,71,13,10,26,10]))return 'image/png';
 if(match(0,[82,73,70,70])&&match(8,[87,69,66,80]))return 'image/webp';
 return null;
}
export async function validatePhoto(file){
 if(!file||typeof file.arrayBuffer!=='function'||file.size<12||file.size>MAX_PHOTO)throw new AppError(400,'Choose an image up to 4 MB');
 const bytes=new Uint8Array(await file.arrayBuffer()),type=typeOf(bytes);
 if(!type||file.type!==type)throw new AppError(400,'Unsupported image format');
 return {bytes,type};
}
export async function uploadPhoto(bucket,item,file){
 if(!bucket)throw new AppError(503,'Photo storage unavailable');
 const {bytes,type}=await validatePhoto(file);
 await bucket.put(mediaKey(item),bytes,{httpMetadata:{contentType:type}});
}
export async function getPhoto(bucket,item){
 if(!bucket)throw new AppError(404,'Photo not found');
 const object=await bucket.get(mediaKey(item));
 if(!object||!['image/jpeg','image/png','image/webp'].includes(object.httpMetadata?.contentType))throw new AppError(404,'Photo not found');
 return new Response(object.body,{headers:secureHeaders({'Content-Type':object.httpMetadata.contentType,'Content-Length':String(object.size),'Cross-Origin-Resource-Policy':'same-origin'})});
}
export async function photoIds(bucket,items){
 if(!bucket)return new Set();
 // One head per visible item (24 per page); no broad bucket scans or unrelated records.
 const result=await Promise.all(items.map(async i=>await bucket.head(mediaKey(i))?i.id:null));return new Set(result.filter(Boolean));
}
