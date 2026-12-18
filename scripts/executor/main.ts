import path from 'node:path'
import { startTaskServer } from './server'
const root=path.resolve(process.env.JULIU_EXECUTOR_DIR||'data/juliu-executor')
const service=await startTaskServer({root,workspace:path.resolve(process.env.JULIU_WORKSPACE_DIR||'data/workspaces'),port:Number(process.env.JULIU_EXECUTOR_PORT)||undefined,onShutdown:()=>process.exit(0)})
let stopping=false
for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>{if(stopping)return;stopping=true;void service.close().finally(()=>process.exit(0))})
console.log('Mesa独立任务服务已启动：'+service.origin)
