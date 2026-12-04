import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import './style.css'
import { initializeWebWorkspace } from '@/services/storage/web'

const app = createApp(App)
app.use(createPinia())
const host=document.getElementById('app')!
async function start(){
  host.replaceChildren()
  const status=document.createElement('p');status.style.cssText='padding:48px;font:16px sans-serif';status.textContent='正在恢复项目…';host.append(status)
  try{
    await initializeWebWorkspace(label=>{status.textContent=label})
    app.use(router);app.mount('#app')
  }catch(error){
    status.textContent=error instanceof Error?error.message:'项目恢复失败'
    const retry=document.createElement('button');retry.textContent='重试';retry.onclick=()=>{void start()};host.append(retry)
  }
}
void start()
