import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync, existsSync} from 'node:fs'
import {join} from 'node:path'

function* sourceFiles(root){
  for (const entry of readdirSync(root,{withFileTypes:true})){
    const path=join(root,entry.name)
    if (entry.isDirectory())yield* sourceFiles(path)
    else if(entry.isFile()) yield path
  }
}

test('desktop source, build hooks and both dependency locks are independent',()=>{
  const roots=['desktop','src-tauri/src','scripts']
  const manifests=['package.json','package-lock.json','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/build.rs','src-tauri/tauri.conf.json','index.html','vite.config.js']
  const obsolete=new RegExp(['pi'+'done','engine[.]tar[.]gz','[.]cache[/\\\\]workbench','ADOING_ENGINE_'].join('|'),'i')
  for(const path of [...manifests,...roots.flatMap(root=>[...sourceFiles(root)])]){
    assert.doesNotMatch(readFileSync(path,'utf8'),obsolete,path)
  }
  assert.equal(existsSync('engine/prepare.ps1'),false)
  assert.equal(existsSync('src-tauri/engine.tar.gz'),false)
  const config=JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8'))
  assert.deepEqual(config.bundle.resources,['THIRD_PARTY_NOTICES.txt'])
  assert.ok(!JSON.stringify(config).includes('remote-debugging-port'))
})
