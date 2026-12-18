import {randomUUID} from 'node:crypto'
import {enableTeamDesktopWindow,resolveTeamDesktopOrigin} from '../scripts/workspaces/teamDesktopEndpoint'
import {BrowserWindow,session,type IpcMain,type WebContents} from 'electron'

function personalOrigin(value:string){
  const url=new URL(value)
  const dev=process.env.VITE_DEV_SERVER_URL
  return url.protocol==='aicut-app:'&&url.hostname==='app'||!!dev&&url.origin===new URL(dev).origin
}

export function registerTeamWorkspaceIpc(ipc:IpcMain, trusted:WeakSet<WebContents>){
  ipc.handle('desktop:openTeamWorkspace',async(event,address:unknown)=>{
    if(!event.senderFrame||!trusted.has(event.sender)||event.senderFrame!==event.sender.mainFrame||!personalOrigin(event.senderFrame.url))
      throw Error('请从桌面工作台打开团队窗口。')
    const origin=resolveTeamDesktopOrigin(address)
    await enableTeamDesktopWindow(origin)
    const isolated=session.fromPartition('mesa-team-'+randomUUID(),{cache:false})
    isolated.setPermissionCheckHandler(()=>false)
    isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false))
    isolated.webRequest.onBeforeRequest((details,callback)=>{
      const url=new URL(details.url)
      const socket=url.protocol==='ws:'&&url.host===origin.host
      callback({cancel:url.origin!==origin.origin&&!socket})
    })
    const parent=BrowserWindow.fromWebContents(event.sender)
    if(!parent||parent.isDestroyed())throw Error('桌面工作台已关闭。')
    const win=new BrowserWindow({
      width:1120,height:780,minWidth:720,minHeight:480,parent,
      title:'Mesa 团队工作台',autoHideMenuBar:true,show:false,
      webPreferences:{session:isolated,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}
    })
    const navigation=(event:Electron.Event,url:string)=>{
      if(new URL(url).origin!==origin.origin)event.preventDefault()
    }
    win.webContents.on('will-navigate',navigation)
    win.webContents.on('will-redirect',navigation)
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    win.once('closed',()=>{void isolated.clearStorageData().catch(()=>{})})
    win.once('ready-to-show',()=>win.show())
    try{await win.loadURL(origin.href)}
    catch{if(!win.isDestroyed())win.destroy();throw Error('无法加载团队工作台。')}
  })
}
