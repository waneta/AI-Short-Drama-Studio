import type {useProjectStore} from '@/stores'
import type {Episode,Work} from './types'
import {newId} from './state'

/** Only for the newly created, empty canvas. Never replace an existing script. */
export async function seedEpisode(store:ReturnType<typeof useProjectStore>,w:Work,e:Episode){
  if(!e.plan&&!e.brief)return
  if(store.current?.id!==e.projectId||store.current.script)throw Error('当前项目已变化或已有剧本，未写入梗概。')
  const ratio=w.planning?.settings.ratio
  store.setScript({id:'s_'+newId(),topic:e.title,content:e.brief,keywords:[],style:'cinematic',
    aspectRatio:ratio==='9:16'||ratio==='4:3'||ratio==='1:1'?ratio:'16:9',
    shotDuration:e.plan?Math.max(1,Math.round(e.plan.seconds/e.plan.shots)):5,
    targetDurationSec:e.plan?.seconds,createdAt:Date.now()})
  const script=store.current?.script as import('@/types').Project['script']
  if(script)store.setAspectRatio(script.aspectRatio)
  await store.save()
}
