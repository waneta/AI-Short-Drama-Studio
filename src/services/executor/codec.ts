/** Structured task values; functions/signals are protocol markers, binary media travels separately. */
export async function encodeValue(value:any,upload:(blob:Blob)=>Promise<string>,functions?:Map<string,Function>,path=''):Promise<any> {
 if(value===undefined)return {$undefined:true}
 if(typeof value==='function'){functions?.set(path,value);return {$function:path,question:/\.(?:askUser|approve)$/.test(path),ignore:/\.followSteering$/.test(path)}}
 if(typeof AbortSignal!=='undefined'&&value instanceof AbortSignal)return {$signal:true}
 if(value instanceof Blob)return {$blob:{id:await upload(value),type:value.type,name:value instanceof File?value.name:undefined}}
 if(Array.isArray(value))return Promise.all(value.map((v,i)=>encodeValue(v,upload,functions,path+'.'+i)))
 if(value&&typeof value==='object'){const out:any={};for(const [k,v]of Object.entries(value))if(!['__proto__','prototype','constructor'].includes(k))out[k]=await encodeValue(v,upload,functions,path+'.'+k);return out}
 return value
}
export async function decodeValue(value:any,download:(id:string)=>Promise<Blob>,fn?:(path:string,question:boolean,ignore:boolean)=>Function,signal?:AbortSignal):Promise<any>{
 if(value&&typeof value==='object'){
  if(value.$undefined)return undefined
  if(value.$signal)return signal
  if(typeof value.$function==='string')return fn?.(value.$function,!!value.question,!!value.ignore)
  if(value.$blob){const b=await download(value.$blob.id);return value.$blob.name?new File([b],value.$blob.name,{type:value.$blob.type}):new Blob([b],{type:value.$blob.type})}
  if(Array.isArray(value))return Promise.all(value.map(v=>decodeValue(v,download,fn,signal)))
  const out:any={};for(const [k,v]of Object.entries(value))if(!['__proto__','prototype','constructor'].includes(k))out[k]=await decodeValue(v,download,fn,signal);return out
 }
 return value
}
