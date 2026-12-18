import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './style.css'
const host=document.getElementById('app')!
async function start(){
  if(import.meta.env.VITE_MESA_TEAM==='true'){
    const {default:TeamKnowledge}=await import('./views/TeamKnowledgeView.vue')
    createApp(TeamKnowledge).mount(host)
    return
  }
  host.replaceChildren()
  const status=document.createElement('p');status.style.cssText='padding:48px;font:16px sans-serif';status.textContent='正在恢复项目…';host.append(status)
  try{
    const [{default:App},{router},{initializeWebWorkspace}]=await Promise.all([
      import('./App.vue'),import('./router'),import('@/services/storage/web'),
    ])
    await initializeWebWorkspace(label=>{status.textContent=label})
    createApp(App).use(createPinia()).use(router).mount(host)
  }catch(error){
    status.textContent=error instanceof Error?error.message:'项目恢复失败'
    const retry=document.createElement('button');retry.textContent='重试';retry.onclick=()=>{void start()};host.append(retry)
  }
}
void start()
