export const opError=reason=>Object.assign(new Error(),{code:'VALIDATION',details:{reason}})

export async function encodeFile(file,verify) {
  if (!file || !file.name.toLowerCase().endsWith('.xlsx')) throw opError('file')
  if (file.size>4194304) throw opError('limit')
  const bytes=new Uint8Array(await file.arrayBuffer())
  if (verify) verify(bytes)
  let s=''
  for (let i=0;i<bytes.length;i+=16384) s+=String.fromCharCode(...bytes.subarray(i,i+16384))
  return btoa(s)
}

