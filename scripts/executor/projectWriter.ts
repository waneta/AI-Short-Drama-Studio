import type { IncomingMessage,ServerResponse } from 'node:http'
import { WorkspaceStore } from '../workspaces/store'
import { Serial } from '../workspaces/files'
import { mergeProjectChanges } from '../../src/services/executor/merge'
import { TaskDatabase } from './database'
export class ProjectWriter {
 private serial=new Serial()
 constructor(private store:WorkspaceStore,private tasks:TaskDatabase){}
 async save(input:any,taskId?:string) {return this.serial.run(async()=>{
  const project=input.project||input,base=input.base,old=await this.store.project(project.id)
  if(taskId&&this.tasks.task(taskId).projectId!==project.id)throw Error('后台任务不能修改其他项目')
  let reference=base
  if(!reference&&taskId)reference=this.tasks.open(this.tasks.row(taskId).shadow)
  if(old && !reference && (old.storageRevision||0)!==(project.storageRevision||0))throw Object.assign(Error('项目基线缺失，请重新打开项目后保存'),{status:409})
  const conflicts:string[]=[],merged=old?mergeProjectChanges(reference||old,project,old,conflicts):project
  const saved=await this.store.saveProject({...merged,storageRevision:old?.storageRevision||0})
  if(taskId){this.tasks.db.prepare('UPDATE tasks SET shadow=? WHERE id=?').run(this.tasks.seal({...project,storageRevision:saved.storageRevision,folderPath:saved.folderPath}),taskId);if(conflicts.length){const prior=this.tasks.task(taskId).conflicts||[];this.tasks.patch(taskId,{conflicts:[...new Set([...prior,...conflicts])].slice(0,100)});this.tasks.event(taskId,'conflict',{fields:conflicts})}}
  return taskId ? {...project,storageRevision:saved.storageRevision,folderPath:saved.folderPath} : saved
 })}
}
