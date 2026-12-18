import {request} from 'node:http'

export function resolveTeamDesktopOrigin(raw:unknown){
  try{
    if(typeof raw!=='string'||raw.length>240)throw Error()
    const address=new URL(raw)
    if(address.protocol!=='http:'||!['127.0.0.1','[::1]','localhost'].includes(address.hostname)||
      address.username||address.password||address.search||address.hash||address.pathname!=='/'||!address.port)
      throw Error()
    if(address.hostname==='localhost')address.hostname='127.0.0.1'
    return address
  }catch{throw Error('请输入带端口的本机团队工作台地址。')}
}

export function enableTeamDesktopWindow(origin:URL){
  const url=new URL('/__mesa-team/rpc',origin)
  return new Promise<void>((resolve,reject)=>{
    const unavailable=()=>reject(Error('无法连接本机团队工作台，请检查地址和服务。'))
    const body=JSON.stringify({op:'desktopAvailability'})
    const call=request(url,{method:'POST',timeout:4000,headers:{'X-Mesa-Team':'1','Content-Type':'application/json',
      'Content-Length':Buffer.byteLength(body)}},response=>{
      if(response.statusCode!==200){response.resume();unavailable();return}
      let input=''
      response.setEncoding('utf8')
      response.on('data',chunk=>{
        input+=chunk
        if(input.length>2048){response.destroy();unavailable()}
      })
      response.once('error',unavailable)
      response.once('end',()=>{
        try{if(JSON.parse(input).mode==='team')resolve();else unavailable()}
        catch{unavailable()}
      })
    })
    call.once('timeout',()=>{call.destroy();unavailable()})
    call.once('error',unavailable)
    call.end(body)
  })
}
