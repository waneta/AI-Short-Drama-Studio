/** Runtime changes before buildStart must not dereference an uninitialized Vue compiler. */
import assert from 'node:assert/strict'
import path from 'node:path'
import vue from '@vitejs/plugin-vue'
import {loadConfigFromFile} from 'vite'
const context={file:path.resolve('data/startup-regression.json'),modules:[],read:async()=>'{}',server:{ws:{send(){}}}}
const original=vue()
assert.throws(()=>original.handleHotUpdate(context),/Cannot read properties of null.*invalidateTypeCache/)
const loaded=await loadConfigFromFile({command:'serve',mode:'web'},path.resolve('vite.config.ts'))
assert(loaded,'Vite configuration must load')
const plugin=loaded.config.plugins.flat(Infinity).find(p=>p?.name==='vite:vue')
assert.equal(typeof plugin.api.options.compiler.parse,'function','compiler must exist before buildStart')
assert.doesNotThrow(()=>plugin.handleHotUpdate(context))
const ignored=loaded.config.server.watch.ignored
assert(ignored.includes('**/data/**'),'project saves, task output and browser profiles must not trigger source HMR')
assert.notEqual(loaded.config.server.hmr?.overlay,false,'error overlays must remain enabled')
console.log('PASS original plugin reproduces null compiler error; configured plugin handles pre-build runtime changes; runtime data excluded from HMR; real error overlay retained')
