// Real-browser acceptance for the 0.12.0 review items, against a built ADoing service.
// Usage: node scripts/review-ui.mjs <ADoing-Server.exe> [scenario ...]   (default: all)
// Each scenario uses a fresh data directory, a temporary Git repository and headless Edge.
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const binary = resolve(process.argv[2])
const wanted = process.argv.slice(3)
const shots = resolve(process.env.ADOING_EVIDENCE || '.cache/evidence/ui')
mkdirSync(shots, { recursive: true })

function repo(dir, name) {
  const root = join(dir, name)
  mkdirSync(root)
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '-b', 'main')
  writeFileSync(join(root, 'base.txt'), 'ok')
  git('add', '.')
  git('-c', 'user.email=local@example.invalid', '-c', 'user.name=Local', 'commit', '-m', 'initial')
  return root
}
async function service(home, fn) {
  const child = spawn(binary, [], {
    env: { ...process.env, ADOING_DESKTOP_HOME: home, ADOING_PORT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line')
    const url = new URL(line.split(' ')[1])
    const req = async (op, data = {}) => {
      const reply = await fetch(url.origin + '/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: url.origin, Authorization: 'Bearer ' + url.hash.slice(1) },
        body: JSON.stringify({ op, ...data }),
      })
      return reply.json()
    }
    const api = async (op, data) => {
      const r = await req(op, data)
      assert.equal(r.error, undefined, `${op}: ${r.error}`)
      return r.value
    }
    await fn({ url: url.href, api, req })
  } finally {
    child.stdin.end('stop\n')
    await exited
  }
}
async function page(browser, url, size = { width: 1280, height: 860 }, lang = 'zh') {
  const context = await browser.newContext({ viewport: size })
  await context.addInitScript((l) => {
    localStorage.setItem('adoing.language', l)
    if (!localStorage.getItem('adoing.onboarding')) localStorage.setItem('adoing.onboarding', 'skipped')
  }, lang)
  const p = await context.newPage()
  await p.goto(url)
  return p
}
const notice = (p) => p.locator('.ant-message-notice').last()
const english = JSON.parse(readFileSync(new URL('../desktop/english.json', import.meta.url), 'utf8'))
const NAV_MODELS = english['模型与角色'],
  EDIT = english['编辑'],
  SAVE = english['保存配置']

const scenarios = {
  async liveSkill(browser,dir) {
    const home=join(dir,'user'), folder=join(home,'.codex','skills','example')
    const saved={HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE}
    mkdirSync(join(folder,'refs'),{recursive:true})
    writeFileSync(join(folder,'SKILL.md'),'OLD')
    process.env.HOME=process.env.USERPROFILE=home
    try {
      await service(join(dir,'data'),async({api,req,url})=>{
        await api('configureSources',{add:await api('scan'),remove:[]})
        const {id,revision}= (await api('state')).skills[0]
        writeFileSync(join(folder,'SKILL.md'),'NEW')
        writeFileSync(join(folder,'refs','guide.md'),'source 1')
        writeFileSync(join(folder,'.env'),'SECRET')
        const p=await page(browser,url)
        p.setDefaultTimeout(7000)
        await p.locator('[data-preferences]').click()
        await p.locator('[data-category="技能库"]').click()
        await p.locator('.skill-title').click()
        await p.waitForFunction(()=>document.querySelector('[aria-label="SKILL.md"]')?.value==='NEW')
        await p.locator('[data-files-editor]').getByText('refs',{exact:true}).click()
        await p.locator('[data-files-editor]').getByText('guide.md').click()
        await p.waitForFunction(()=>document.querySelector('[aria-label="refs/guide.md"]')?.value==='source 1')
        await p.screenshot({path:join(shots,'live-source.png')})
        writeFileSync(join(folder,'refs','guide.md'),'source 2')
        const args={id,revision,path:'refs/guide.md'}
        assert.equal((await api('skillFile',args)).text,'source 2')
        for (const path of ['.env','../SKILL.md','refs/../../secret']) assert((await req('skillFile',{...args,path})).error)
        rmSync(join(folder,'SKILL.md'))
        assert((await req('skillFile',{...args,path:'SKILL.md'})).error)
        await p.close()
      })
    } finally {
      for(const [k,v] of Object.entries(saved)) if(v===undefined)delete process.env[k];else process.env[k]=v
    }
  },
  async streaming(browser,dir){
    const {createServer}=await import('node:http')
    let resume, n=0
    const mock=createServer((q,r)=>{
      q.resume()
      q.on('end',()=>{
        r.writeHead(200,{'Content-Type':'text/event-stream'})
        const part=(delta,finish_reason=null)=>r.write('data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\n\n')
        const end=()=>r.end('data: [DONE]\n\n')
        if(++n===1){
          part({content:'Checking'})
          resume=()=>{
            part({content:' project',tool_calls:[{index:0,id:'call1',type:'function',function:{name:'read',arguments:'{"path":"base.txt"}'}}]},'tool_calls')
            end()
          }
        }else{
          part({content:n===2?'Final':' text'},n===2?'length':'stop')
          end()
        }
      })
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try {
      await service(join(dir,'data'),async({api,url})=>{
        const project=await api('register',{root:repo(dir,'stream')})
        const pid=project.id
        await api('project',{...project,pid,tools:true})
        const profile=await api('profile',{name:'sse',kind:'chat',nativeTools:true,stream:true,model:'test',base:'http://127.0.0.1:'+mock.address().port+'/v1'})
        await api('roles',{plan:profile.id})
        const {id}=await api('create',{pid,title:'stream-test',goal:'test'})
        await api('chat',{pid,id,body:'go'})
        const p=await page(browser,url)
        p.setDefaultTimeout(8000)
        await p.locator('.card',{hasText:'stream-test'}).click()
        await p.locator('.ant-segmented-item',{hasText:'运行记录'}).click()
        const row=p.locator('.logrow',{hasText:'Checking'})
        await row.locator('[data-kind=generating]').waitFor()
        const seq=await row.getAttribute('data-seq')
        await row.click()
        resume()
        await p.locator('[data-log-reading]').getByText('Checking project').waitFor()
        await p.locator('[data-log-back]').click()
        await row.locator('[data-kind=explanation]').waitFor()
        assert.equal(await row.getAttribute('data-seq'),seq)
        await p.locator('.logrow',{hasText:'模型输出异常长'}).first().waitFor()
        const t=(await api('state')).tasks.find(x=>x.id===id)
        assert.equal(t.events.filter(e=>e.text.includes('Checking')).length,1)
        assert(t.events.some(e=>e.upstreamCut && e.text==='Final'))
        await p.screenshot({path:join(shots,'stream.png')})
        await p.close()
      })
    }finally{mock.closeAllConnections();mock.close()}
  },
  async expansion(browser,dir){
    const {createServer}=await import('node:http')
    let finish,started
    const ready=new Promise(ok=>started=ok)
    const requests=[]
    const mock=createServer(async(q,r)=>{
      let data=''
      for await(const part of q)data+=part
      requests.push(data)
      const respond=value=>r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}))
      if(requests.length===1) respond({jobs:[{title:'first',write:['a.txt']}]})
      else if(requests.length===2) {
        finish=()=>respond({summary:'first done',files:[{path:'a.txt',content:'one'}]})
        started()
      }else if(requests.length===3) respond({jobs:[{title:'second',after:[0],write:['b.txt']}]})
      else respond({summary:'second done',files:[{path:'b.txt',content:'two'}]})
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try{
      await service(join(dir,'data'),async({api,req,url})=>{
        const {id:pid}=await api('register',{root:repo(dir,'team')})
        const profile=await api('profile',{name:'team',kind:'chat',model:'test',base:'http://127.0.0.1:'+mock.address().port+'/v1'})
        await api('roles',{plan:profile.id,build:profile.id})
        const {id}=await api('create',{pid,title:'expansion-test',goal:'test'})
        const w=await api('approve',{id,plan:'- [ ] test'})
        await api('build',{pid,id,team:true})
        await Promise.race([ready,delay(5000)])
        assert(finish)
        const p=await page(browser,url)
        p.setDefaultTimeout(8500)
        await p.locator('button.nav',{hasText:'项目演进'}).click()
        const track=p.locator('[data-flow=on]')
        await track.waitFor()
        assert(await track.locator('.rail').evaluate(el=>el.getAnimations({subtree:true}).length>0))
        await p.emulateMedia({reducedMotion:'reduce'})
        assert.equal(await track.locator('.rail').evaluate(el=>el.getAnimations({subtree:true}).length),0)
        await p.emulateMedia({reducedMotion:'no-preference'})
        await p.screenshot({path:join(shots,'running.png')})
        await track.locator('button').click()
        const state=async()=>(await api('state')).tasks.find(x=>x.id===id)
        const run=(await state()).job.run
        assert((await req('expandTeam',{pid,id,run:'old',body:'bad'})).error)
        await p.getByPlaceholder('向负责人说明需要补充的分工').fill('add second')
        await p.getByRole('button',{name:'增派 Worker'}).click()
        for(let i=0;i<100 && (await state()).workers.jobs.length<2;i++)await delay(100)
        assert.equal((await state()).workers.jobs.length,2)
        assert(requests[2].includes('add second'))
        assert.equal(requests.length,3)
        await p.screenshot({path:join(shots,'expanded.png')})
        finish()
        for(let i=0;i<100 && (await state()).busy;i++)await delay(100)
        const done=await state()
        assert(!done.problem,done.problem)
        assert.equal(readFileSync(join(w.path,'b.txt'),'utf8'),'two')
        assert((await req('expandTeam',{pid,id,run,body:'stale'})).error)
        await p.close()
      })
    }finally{mock.closeAllConnections();mock.close()}
  },
  async skillChunks(browser,dir){
    const {createServer}=await import('node:http')
    const calls=[],answers=[]
    const mock=createServer(async(q,r)=>{
      let data=''
      for await(const part of q)data+=part
      calls.push(data)
      r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
        choices:[{message:{content:JSON.stringify(answers.shift() || {answer:'unexpected'})}}]
      }))
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try {
      await service(join(dir,'data'),async({api})=>{
        const {id:pid}=await api('register',{root:repo(dir,'chunks')})
        const base='http://127.0.0.1:'+mock.address().port+'/v1'
        const profile=await api('profile',{name:'demo',kind:'chat',base,model:'test'})
        await api('roles',{plan:profile.id,rolesVersion:(await api('state')).rolesVersion})
        const file=(path,body)=>({path,data:Buffer.from(body).toString('base64')})
        const skill=await api('importSkill',{name:'pages',files:[
          file('SKILL.md','INDEX_MAIN'),file('pages/a.md','字'.repeat(5333)+'😀CHUNK_END')
        ]})
        await api('skill',{...skill,enabled:true,roles:['plan']})
        const read=offset=>({tool:'skill',id:skill.id,path:'pages/a.md',offset})
        async function run(title,replies){
          calls.length=0
          answers.push(...replies)
          const {id}=await api('create',{pid,title,goal:title})
          await api('chat',{pid,id,body:'start'})
          for(let i=0;i<200;i++){
            const task=(await api('state')).tasks.find(t=>t.id===id)
            if(!task.busy){
              const log=await api('skillUsage',{pid,id})
              assert.equal(answers.length,0)
              return {task,rows:log.rows || []}
            }
            await delay(100)
          }
          assert.fail('task timed out')
        }
        const ok=await run('split',[read(0),read(15999),{answer:'done'}])
        assert.ok(!ok.task.problem)
        assert.equal(ok.rows.length,1,'同一执行者同一文件版本的片段归入一条使用记录')
        assert.equal(calls.length,3)
        assert.ok(!calls[0].includes('字'.repeat(10)))
        assert.ok(calls[1].includes('字'.repeat(5333))&&!calls[1].includes('CHUNK_END'))
        assert.ok(calls[2].includes('😀CHUNK_END')&&!calls[2].includes('�'))
        const bad=await run('invalid',[read(16000)])
        assert.match(bad.task.problem,/技能片段位置无效/)
        assert.equal(bad.rows.length,0)
        assert.equal(calls.length,1)
        const cap=await run('cap',Array.from({length:7},(_,i)=>read(i*3)))
        assert.match(cap.task.problem,/重复或超量工具调用/)
        assert.equal(calls.length,7)
        assert.equal(cap.rows.length,1)
        for(let i=1;i<=6;i++)assert.equal(calls[i].split('技能工具返回的只读资料').length-1,i)
      })
    }finally{mock.close()}
  },
  async skillRead(browser,dir){
    const {createServer}=await import('node:http')
    const calls=[],answers=[]
    const mock=createServer(async(q,r)=>{
      let body=''
      for await (const chunk of q) body+=chunk
      calls.push(body)
      r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(answers.shift())}}]}))
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try {
      await service(join(dir,'data'),async({url,api})=>{
        const {id:pid}=await api('register',{root:repo(dir,'reading')})
        const model=await api('profile',{name:'demo',kind:'chat',base:'http://127.0.0.1:'+mock.address().port+'/v1',model:'test'})
        await api('roles',{plan:model.id,rolesVersion:(await api('state')).rolesVersion})
        const file=(path,body)=>({path,data:Buffer.from(body).toString('base64')})
        const skill=await api('importSkill',{name:'colours',files:[file('SKILL.md','---\ndescription: Colour guide\n---\nMAIN_TEXT_800'),file('references/navy.md','REFERENCE_800'),file('image.bin',[0,255])]})
        const enabled=await api('skill',{...skill,enabled:true,roles:['plan']})
        const ref=await api('note',{pid,role:'plan',title:'manual',kind:'reference',body:'NOTE_800'})
        const task=await api('create',{pid,title:'skill history',goal:'verify'})
        answers.push({tool:'skill',id:skill.id,path:'SKILL.md'},{tool:'memory',id:ref.id},{tool:'skill',id:skill.id,path:'references/navy.md'},{answer:'checked'})
        await api('chat',{pid,id:task.id,body:'check materials'})
        let current
        for(let i=0;i<130;i++){
          current=(await api('state')).tasks.find(t=>t.id===task.id)
          if(!current.busy)break
          await delay(100)
        }
        assert.ok(!current.problem && !current.busy,current.problem)
        assert.equal(calls.length,4)
        assert.ok(calls[0].includes('Colour guide') && calls[0].includes('references/navy.md'))
        assert.ok(!calls[0].includes('MAIN_TEXT_800')&&!calls[0].includes('REFERENCE_800')&&!calls[0].includes('image.bin'))
        assert.ok(calls[1].includes('MAIN_TEXT_800')&&!calls[1].includes('NOTE_800'))
        assert.ok(calls[2].includes('NOTE_800')&&!calls[2].includes('REFERENCE_800'))
        assert.ok(calls[3].includes('REFERENCE_800'))
        await api('saveSkillFile',{id:skill.id,revision:enabled.revision,path:'references/navy.md',text:'changed'})
        const p=await page(browser,url)
        p.setDefaultTimeout(6500)
        await p.locator('.card',{hasText:task.title}).click()
        await p.getByText('使用的资料',{exact:true}).click()
        const section=p.locator('[data-skill-history]')
        const row=section.locator('[data-skill-source=read]').first()
        await row.locator('summary').click()
        await row.getByText('references/navy.md').waitFor()
        await row.getByText(new RegExp(enabled.revision)).waitFor()
        assert.equal(await section.locator('details').count(),2)
        await p.locator('[data-memory-source=read]').waitFor()
        await p.screenshot({path:join(shots,'skill-usage.png')})
        await p.context().close()
      })
    } finally {mock.close()}
  },
  async mainSources(browser,dir){
    const home=join(dir,'user')
    const saved={HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE}
    for (const name of ['formatter','reader']){
      const folder=join(home,'.codex','skills',name)
      mkdirSync(folder,{recursive:true})
      writeFileSync(join(folder,'SKILL.md'),'# '+name)
    }
    process.env.HOME=process.env.USERPROFILE=home
    try{
      await service(join(dir,'data'),async({api,req,url})=>{
        const project=await api('register',{root:repo(dir,'source-tools')})
        const main=await api('conversation',{pid:project.id,title:'test',goal:'test'})
        const stale={add:[(await api('scan'))[0]],remove:[],enable:{id:main.id,pid:project.id,previous:'stale'}}
        assert.ok((await req('configureSources',{...stale,enable:{...stale.enable,id:'unknown'}})).error)
        assert.ok((await req('configureSources',stale)).error)
        assert.equal((await api('state')).skills.length,0)
        const p=await page(browser,url)
        p.setDefaultTimeout(6000)
        await p.locator('button.nav',{hasText:'智能对话'}).click()
        const text=p.locator('.compose textarea')
        await text.fill('/skills')
        await text.press('Enter')
        const tool=p.locator('.main-tools')
        await tool.getByText('查找全局技能').click()
        const pick=(name)=>tool.locator('[data-main-source]',{hasText:name})
        const confirm=p.locator('.ant-modal-confirm')
        await pick('reader').getByText('仅加载到全局库').click()
        await confirm.locator('button').first().click()
        await confirm.waitFor({state:'hidden'})
        assert.equal((await api('state')).skills.length,0)
        await pick('reader').getByText('仅加载到全局库').click()
        await confirm.locator('.ant-btn-primary').click()
        await pick('reader').waitFor({state:'hidden'})
        await pick('formatter').getByText('加载并启用').click()
        await confirm.waitFor()
        await p.screenshot({path:join(shots,'main-sources.png')})
        await confirm.locator('.ant-btn-primary').click()
        await pick('formatter').waitFor({state:'hidden'})
        const state=await api('state')
        assert.equal(state.skills.length,2)
        assert.equal(state.projects[0].mainSkills.formatter,state.skills.find(s=>s.name==='formatter').id)
        assert.ok(!state.projects[0].mainSkills.reader)
        assert.equal(state.tasks.length,1)
        assert.equal(state.tasks[0].chat.length,0)
        await p.context().close()
      })
    } finally {
      for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value
    }
  },
  async sources(browser,dir){
    const home=join(dir,'user')
    const saved={HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE}
    for (const root of ['.agents','.codex']){
      const folder=join(home,root,'skills','formatter')
      mkdirSync(folder,{recursive:true})
      writeFileSync(join(folder,'SKILL.md'),'# format '+root)
    }
    process.env.HOME=process.env.USERPROFILE=home
    try{
      const data=join(dir,'data')
      let old
      await service(data,async({api,url})=>{
        const p=await page(browser,url)
        p.setDefaultTimeout(5500)
        await p.locator('[data-preferences]').click()
        await p.locator('[data-category="技能库"]').click()
        const manage=p.getByRole('button',{name:'管理全局加载'})
        const modal=p.locator('[data-sources]')
        await manage.click()
        const search=modal.getByPlaceholder('搜索名称或来源路径')
        await search.fill('.agents')
        await modal.getByText('全选筛选结果').click()
        await search.fill('.codex')
        assert.equal(await modal.locator('input[type="checkbox"]:checked').count(),0)
        await modal.getByText('全选筛选结果').click()
        await search.fill('')
        assert.equal(await modal.locator('input[type="checkbox"]:checked').count(),2)
        const save=async()=>{
          await modal.getByRole('button',{name:'保存加载选择'}).click()
          await modal.waitFor({state:'hidden'})
        }
        await save()
        const skills=async()=>(await api('state')).skills
        const list=await skills()
        assert.equal(list.length,2)
        old=list.find(s=>s.source.includes('.agents'))
        const project=await api('register',{root:repo(dir,'sources')})
        await api('roleSkill',{pid:project.id,role:'lead',skill:old.id,name:old.name,revision:old.revision,previous:null,active:true})
        // Registering the first project replaces the home settings panel on the next poll.
        // Re-enter with that project loaded before interacting with the new panel.
        await p.reload()
        await p.locator('.board').waitFor()
        await p.locator('[data-preferences]').click()
        await p.locator('[data-scope="global"]').click()
        await p.locator('[data-category="技能库"]').click()
        await manage.click()
        await search.fill('.agents')
        await modal.locator('input[type="checkbox"]').click()
        await p.screenshot({path:join(shots,'sources.png')})
        await p.keyboard.press('Escape')
        await modal.waitFor({state:'hidden'})
        assert.equal((await skills()).length,2)
        await manage.click()
        await search.fill('.agents')
        await modal.locator('input[type="checkbox"]').click()
        await save()
        assert.equal((await skills()).length,1)
        assert.equal((await api('state')).projects[0].leadSkills.formatter,old.id)
        await p.context().close()
      })
      await service(data,async({api,req})=>{
        const state=await api('state')
        assert.equal(state.skills.length,1)
        const candidate=(await api('scan')).find(s=>s.source===old.source)
        const msg={add:[candidate],remove:[]}
        await api('configureSources',msg)
        assert.ok((await req('configureSources',msg)).error)
        const row=(await api('state')).skills.find(s=>s.id===old.id)
        assert.equal(row.source,old.source)
        assert.equal(row.body,old.body)
        assert.equal(row.enabled,false)
        assert.ok((await req('saveSkillFile',{id:row.id,revision:row.revision,path:'SKILL.md',text:'overwrite'})).error)
      })
    } finally {
      for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value
    }
  },
  async instructions(browser,dir){
    await service(join(dir,'data'),async({url,api})=>{
      const a=await api('register',{root:repo(dir,'instructions')})
      const p=await page(browser,url)
      p.setDefaultTimeout(6000)
      const panel=p.locator('.preferences')
      const agent=async()=>{
        await p.locator('[data-preferences]').click()
        await panel.locator('[data-category="Agent"]').click()
      }
      await agent()
      const role=k=>panel.locator('[data-instruction="'+k+'"]')
      const input=k=>role(k).locator('textarea')
      const save=k=>role(k).locator('button').click()
      await input('lead').fill('first draft')
      await input('build').fill('two')
      await save('build')
      await role('build').locator('button:disabled').waitFor()
      assert.equal(await input('lead').inputValue(),'first draft')
      await api('instruction',{pid:a.id,role:'lead',body:'elsewhere',revision:null})
      await save('lead')
      await p.getByText('角色指令已变化，请重新打开').waitFor()
      assert.equal(await input('lead').inputValue(),'first draft')
      await p.keyboard.press('Escape')
      await panel.waitFor({state:'hidden'})
      await p.reload()
      await agent()
      assert.equal(await input('lead').inputValue(),'elsewhere')
      assert.equal(await input('build').inputValue(),'two')
      await input('lead').fill('')
      await save('lead')
      await role('lead').locator('button:disabled').waitFor()
      await p.screenshot({path:join(shots,'role-instructions.png')})
      await p.reload()
      await agent()
      assert.equal(await input('lead').inputValue(),'')
      assert.equal(await input('build').inputValue(),'two')
      await p.context().close()
    })
  },
  async directory(browser,dir) {
    const root=join(dir,'sample-skill')
    mkdirSync(join(root,'references','nested'),{recursive:true})
    const raw=Buffer.from([0,255,138,9,0,1])
    const file=join(root,'references','nested','icon.bin')
    writeFileSync(file,raw)
    writeFileSync(join(root,'SKILL.md'),'---\nname: example-skill\ndescription: Fixture\n---\n# Example\n')
    writeFileSync(join(root,'references','demo.md'),'original content')
    const home=join(dir,'data')
    let id
    await service(home,async({url,api})=>{
      const p=await page(browser,url)
      p.setDefaultTimeout(6500)
      await p.locator('[data-preferences]').click()
      const dlg=p.locator('.preferences')
      await dlg.locator('[data-category="技能库"]').click()
      const picker=dlg.locator('input[webkitdirectory]')
      await picker.setInputFiles(root)
      const open=dlg.getByRole('button',{name:'example-skill',exact:true})
      await open.waitFor()
      const items=async()=> (await api('state')).skills
      const [row]=await items()
      id=row.id
      assert.equal(row.enabled,false)
      assert.deepEqual(row.roles,[])
      await picker.setInputFiles(root)
      await p.getByText('已有同名技能').waitFor()
      assert.equal((await items()).length,1)
      await open.click()
      const panel=p.locator('[data-files-editor]')
      const edit=panel.locator('textarea')
      await panel.getByText('新增文件',{exact:true}).click()
      const add=p.getByPlaceholder('references/example.md')
      await add.fill('temp.md')
      await p.locator('.ant-modal:visible').filter({has:add}).locator('.ant-btn-primary').click()
      await panel.getByRole('button',{name:'temp.md',exact:true}).waitFor()
      await panel.getByRole('button',{name:'删除 temp.md'}).click()
      await p.locator('.ant-popconfirm .ant-btn-primary').click()
      await panel.getByRole('button',{name:'temp.md',exact:true}).waitFor({state:'hidden'})
      await panel.getByText('references',{exact:true}).click()
      await panel.getByText('demo.md',{exact:true}).click()
      await p.waitForFunction(()=>document.querySelector('[data-files-editor] textarea')?.value==='original content')
      await edit.fill('unsaved draft')
      await panel.getByText('nested',{exact:true}).click()
      await panel.getByText('icon.bin',{exact:true}).click()
      await panel.getByText(/二进制文件/).waitFor()
      const download=p.waitForEvent('download')
      await panel.getByRole('button',{name:'下载原文件'}).click()
      assert.deepEqual(readFileSync(await (await download).path()),raw)
      await p.locator('.ant-message-notice').last().waitFor({state:'hidden',timeout:8000})
      await p.screenshot({path:join(shots,'skill-files.png')})
      await panel.getByText('demo.md',{exact:true}).click()
      assert.equal(await edit.inputValue(),'unsaved draft')
      await panel.getByRole('button',{name:'保存文件'}).click()
      await p.getByText('文件已保存',{exact:true}).last().waitFor()
      await panel.getByText('放弃草稿').waitFor({state:'hidden'})
      const saved=(await items())[0]
      await api('saveSkillFile',{id,revision:saved.revision,path:'notes.md',text:'another edit',create:true})
      await edit.fill('keep my changes')
      await panel.getByRole('button',{name:'保存文件'}).click()
      await p.getByText('技能已变化，请重新核对').waitFor()
      assert.equal(await edit.inputValue(),'keep my changes')
      await p.setViewportSize({width:360,height:800})
      await p.locator('.ant-message-notice').last().waitFor({state:'hidden',timeout:8000})
      await p.screenshot({path:join(shots,'skill-files-mobile.png')})
      await p.keyboard.press('Escape')
      await panel.waitFor({state:'hidden'})
      await open.waitFor()
      await p.context().close()
    })
    await service(home,async({api})=>{
      const item=(await api('state')).skills.find(s=>s.id===id)
      const read=path=>api('skillFile',{id,revision:item.revision,path})
      assert.equal((await read('references/demo.md')).text,'unsaved draft')
      assert.equal((await read('references/nested/icon.bin')).data,raw.toString('base64'))
      assert.equal((await read('notes.md')).text,'another edit')
    })
    assert.equal(readFileSync(join(root,'references','demo.md'),'utf8'),'original content')
    assert.deepEqual(readFileSync(file),raw)
  },
  async matrix(browser,dir){
    await service(join(dir,'data'),async({url,api,req})=>{
      const a=await api('register',{root:repo(dir,'alpha')})
      const b=await api('register',{root:repo(dir,'beta')})
      const add=(pid,name,source)=>api('skill',{pid,name,body:'demo instructions',enabled:false,roles:[],source})
      const global=await add('','style','shared/format')
      const local=await add(a.id,'style','alpha/format')
      const hidden=await add(b.id,'other-private','beta/format')
      const p=await page(browser,url)
      p.setDefaultTimeout(5000)
      const gear=p.locator('[data-preferences]')
      const dialog=p.locator('.preferences')
      const cat=key=>dialog.locator('[data-category="'+key+'"]')
      await p.locator('button.nav',{hasText:'项目总览'}).click()
      await gear.click()
      await cat('技能库').click()
      await dialog.getByText('style',{exact:true}).first().waitFor()
      assert.equal(await dialog.getByText('other-private',{exact:true}).count(),0)
      assert.equal(await dialog.getByText('style',{exact:true}).count(),1)
      assert.equal(await dialog.locator('[data-skill-choice]').count(),0)
      await p.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      await p.locator('button.proj',{hasText:'alpha'}).click()
      await gear.click()
      await cat('Agent').click()
      const choice=(s,r)=>dialog.locator('[data-skill-choice="'+s.id+'-'+r+'"]:visible input')
      const enable=async(s,r)=>{
        await choice(s,r).click()
        await dialog.locator('[data-skill-choice="'+s.id+'-'+r+'"]:visible input:checked:enabled').waitFor()
      }
      await dialog.getByRole('button',{name:'style',exact:true}).first().click()
      const view=p.locator('[data-files-editor]')
      await view.waitFor()
      assert.ok(await view.locator('textarea').evaluate(node=>node.readOnly))
      assert.equal(await view.getByText('保存文件').count(),0)
      await p.keyboard.press('Escape')
      await view.waitFor({state:'hidden'})
      await enable(global,'lead')
      const project=async()=> (await api('state')).projects.find(x=>x.id===a.id)
      for(let i=0;i<30 && !(await project()).leadSkills;i++)await delay(100)
      assert.equal((await project()).leadSkills.style,global.id)
      await choice(local,'lead').click()
      const confirm=p.locator('.ant-modal-confirm')
      await confirm.getByText(/shared\/format/).waitFor()
      await confirm.locator('button').first().click()
      await confirm.waitFor({state:'hidden'})
      assert.equal((await project()).leadSkills.style,global.id)
      await choice(local,'lead').click()
      await confirm.locator('.ant-btn-primary').click()
      await confirm.waitFor({state:'hidden'})
      await dialog.locator('[data-scope="global"]').click()
      await cat('技能库').click()
      await choice(local,'lead').waitFor()
      assert.ok(await choice(local,'lead').isChecked())
      assert.ok(!(await choice(global,'lead').isChecked()))
      assert.equal(await dialog.getByText('other-private',{exact:true}).count(),0)
      assert.ok((await req('roleSkill',{pid:a.id,name:hidden.name,role:'build',skill:hidden.id,revision:hidden.revision,previous:null,active:true})).error)
      await p.screenshot({path:join(shots,'matrix.png')})
      await p.setViewportSize({width:360,height:800})
      await enable(global,'build')
      await enable(local,'plan')
      await delay(350)
      await p.screenshot({path:join(shots,'matrix-mobile.png')})
      await p.reload()
      await gear.click()
      await cat('Agent').click()
      for(const [s,r] of [[local,'plan'],[local,'lead'],[global,'build']])assert.ok(await choice(s,r).isChecked())
      assert.ok(!(await api('state')).projects.find(x=>x.id===b.id).leadSkills)
      await p.context().close()
    })
  },
  async management(browser,dir){
    const {createServer}=await import('node:http')
    const calls=[]
    const answers=[{lookup:'tasks',query:'demo-task'},{manage:'tasks',query:'demo-task',answer:'Please check the task'},'ack']
    const mock=createServer(async(q,r)=>{
      let body=''
      for await(const chunk of q)body+=chunk
      calls.push(body)
      const content=answers.shift()
      r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:typeof content==='string'?content:JSON.stringify(content)}}]}))
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try{
      await service(join(dir,'data'),async({url,api})=>{
        const project=await api('register',{root:repo(dir,'management')})
        const pid=project.id
        await api('project',{...project,pid,tools:true})
        const other=await api('register',{root:repo(dir,'other')})
        await api('create',{pid:other.id,title:'demo-task-private',goal:'other secret'})
        const model=await api('profile',{name:'demo',kind:'chat',base:'http://127.0.0.1:'+mock.address().port+'/v1',model:'test'})
        await api('roles',{plan:model.id,rolesVersion:(await api('state')).rolesVersion})
        const task=await api('create',{pid,title:'demo-task',goal:'sample'})
        const skill=await api('skill',{pid,roles:['plan'],name:'format',body:'STYLE-TEST',enabled:false})
        await api('conversation',{pid,title:'manage',goal:'g'})
        const p=await page(browser,url)
        p.setDefaultTimeout(7000)
        await p.locator('button.proj',{hasText:'management'}).click()
        await p.locator('button.nav',{hasText:'智能对话'}).click()
        const text=p.locator('.compose textarea')
        const submit=async body=>{await text.fill(body);await text.press('Enter')}
        await p.locator('.compose .effort .ant-select').click()
        await p.locator('.ant-select-item-option-content').filter({hasText:/^高$/}).click()
        await p.locator('.ant-message-notice',{hasText:'下一轮生效'}).waitFor()
        await submit('list existing tasks')
        await p.getByText('核对项目操作').click()
        assert.equal(calls.length,2)
        assert.equal(JSON.parse(calls[0]).reasoning_effort,'high')
        assert.ok(calls[1].includes(task.id) && !calls[1].includes('demo-task-private'))
        const tool=p.locator('.main-tools')
        const row=tool.locator('[data-main-task]')
        const confirm=async()=>{
          const dlg=p.locator('.ant-modal-confirm')
          await dlg.locator('.ant-btn-primary').click()
          await dlg.waitFor({state:'hidden'})
        }
        await row.getByText('移到回收站').click()
        await confirm()
        await row.getByText('恢复任务').waitFor()
        await row.locator('input').fill('priority')
        await row.locator('input').press('Enter')
        await row.getByText('保存标签').click()
        await p.locator('.ant-message-notice',{hasText:'已更新标签'}).waitFor()
        const peek=async()=>(await api('state')).tasks.find(t=>t.id===task.id)
        assert.ok((await peek()).deleted)
        assert.deepEqual((await peek()).tags,['priority'])
        await p.screenshot({path:join(shots,'tasks.png')})
        await row.getByText('恢复任务').click()
        await confirm()
        await row.getByText('移到回收站').waitFor()
        assert.ok(!(await peek()).deleted)
        await tool.locator('.ant-modal-close').click()
        await submit('/skills format')
        const entry=tool.locator('[data-main-skill]')
        await entry.getByText('为本项目 Main 启用').click()
        await confirm()
        await entry.getByText('取消本项目指定').waitFor()
        assert.equal((await api('state')).projects.find(r=>r.id===pid).mainSkills.format,skill.id)
        await p.locator('.ant-message-notice').last().waitFor({state:'hidden'})
        await p.screenshot({path:join(shots,'skills.png')})
        await entry.getByText('取消本项目指定').click()
        await confirm()
        await entry.getByText('仅本次使用').click()
        await submit('use supplied material')
        await p.locator('.transcript').getByText('ack',{exact:true}).waitFor()
        assert.ok(calls[2].includes('STYLE-TEST'))
        assert.ok(!(await api('state')).projects.find(r=>r.id===pid).mainSkills.format)
      })
    }finally{mock.close()}
  },
  async memory(browser,dir){
    const {createServer}=await import('node:http')
    const calls=[]
    const answers=[]
    const mock=createServer(async(q,r)=>{
      let body=''
      for await(const chunk of q)body+=chunk
      calls.push(body)
      r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(answers.shift())}}]}))
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try{
      await service(join(dir,'data'),async({url,api})=>{
        const {id:pid}=await api('register',{root:repo(dir,'memo')})
        const model=await api('profile',{name:'demo',kind:'chat',base:'http://127.0.0.1:'+mock.address().port+'/v1',model:'test'})
        await api('roles',{plan:model.id,rolesVersion:(await api('state')).rolesVersion})
        const pref=await api('note',{pid,role:'plan',title:'colour',body:'prefer teal'})
        const ref=await api('note',{pid,role:'plan',title:'reference',kind:'reference',body:'exact shade'})
        answers.push({tool:'memory',id:ref.id},{purpose:'attention',answer:'Please check colour'})
        const main=await api('conversation',{pid,title:'memory',goal:'g'})
        const p=await page(browser,url)
        p.setDefaultTimeout(6500)
        const nav=name=>p.locator('button.nav',{hasText:name}).click()
        await nav('记忆库')
        const filter=p.locator('.memories .sessions .ant-select')
        await filter.click()
        await p.locator('.ant-select-item-option-content',{hasText:'参考资料'}).click()
        await p.locator('.memories button',{hasText:'reference'}).click()
        assert.equal(await p.locator('.memories .sessions > button').count(),1)
        await p.locator('.memories textarea').fill('local draft')
        await api('note',{...ref,body:'changed remotely'})
        await p.getByRole('button',{name:'保存记忆'}).click()
        await p.locator('.ant-message-notice',{hasText:'记忆已变化'}).waitFor()
        assert.equal(await p.locator('.memories textarea').inputValue(),'local draft')
        await p.setViewportSize({width:360,height:800})
        await p.locator('.note-back').click()
        await p.locator('.memories .sessions > button').waitFor()
        await p.locator('.note-back').click()
        assert.equal(await p.locator('.memories textarea').inputValue(),'local draft')
        await p.setViewportSize({width:1280,height:860})
        await nav('智能对话')
        const input=p.locator('.compose textarea')
        await input.fill('/model')
        await input.press('Enter')
        await p.locator('.preferences').waitFor()
        assert.equal(calls.length,0)
        await p.keyboard.press('Escape')
        await p.locator('.preferences').waitFor({state:'hidden'})
        await input.fill('recall')
        await input.press('Enter')
        await p.locator('.transcript',{hasText:'Please check colour'}).waitFor()
        assert.equal(calls.length,2)
        assert.ok(calls[0].includes('prefer teal')&&!calls[0].includes('changed remotely'))
        assert.ok(calls[1].includes('changed remotely'))
        await api('note',{...pref,body:'now green'})
        await p.getByRole('button',{name:/模型请求/}).click()
        await p.locator('[data-context-usage]',{hasText:'文本估算'}).first().waitFor()
        await p.screenshot({path:join(shots,'context-usage.png')})
        await p.keyboard.press('Escape')
        await p.getByRole('button',{name:'会话记忆'}).click()
        const auto=p.locator('[data-memory-source=auto]')
        await auto.getByText('当时版本').click()
        await auto.locator('details[open]').getByText('prefer teal').waitFor()
        await auto.getByText('当前条目').click()
        await auto.locator('details[open]').getByText('now green').waitFor()
        await p.locator('[data-memory-source=read]').getByText('当时版本').click()
        await p.locator('[data-memory-source=read] details[open]').getByText('changed remotely').waitFor()
        assert.equal(await p.locator('[data-memory-source=index]').getByText('当时版本').count(),0)
        await p.screenshot({path:join(shots,'memory.png')})
        await p.keyboard.press('Escape')
        await nav('任务看板')
        await p.getByRole('button',{name:/项目消息/}).click()
        await p.locator('.inboxRow',{hasText:'Please check colour'}).click()
        await p.waitForFunction(()=>document.activeElement?.classList.contains('main-spotlight'))
        await p.screenshot({path:join(shots,'attention.png')})
        assert.equal((await api('state')).tasks.find(t=>t.id===main.id).chat.length,2)
      })
    }finally{mock.close()}
  },
  async preferences(browser,dir) {
    await service(join(dir,'prefs'),async({url,api})=>{
      const p=await page(browser,url)
      p.setDefaultTimeout(5500)
      const gear=p.locator('[data-preferences]')
      const dialog=p.locator('.preferences')
      const cat=(key)=>dialog.locator('[data-category="'+key+'"]')
      await gear.focus()
      await gear.press('Enter')
      await cat('模型与角色').waitFor()
      assert.equal(await dialog.locator('[data-scope]').count(),0)
      await cat('模型与角色').press('End')
      await dialog.getByText(/ADoing · 工作台版本/).waitFor()
      await p.keyboard.press('Home')
      await cat('模型与角色').waitFor()
      await p.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      await p.waitForFunction(()=>document.activeElement?.hasAttribute('data-preferences'))
      const alpha=await api('register',{root:repo(dir,'prefs-a')})
      await api('create',{pid:alpha.id,title:'keep-me',goal:'g'})
      await api('register',{root:repo(dir,'prefs-b')})
      await p.evaluate(id=>localStorage.project=id,alpha.id)
      await p.reload()
      const switcher=p.locator('[data-switcher]')
      await switcher.click()
      const list=p.locator('.project-picker')
      await list.locator('tr[aria-current="true"]',{hasText:'prefs-a'}).waitFor()
      await list.locator('input').fill('prefs-b')
      assert.equal(await list.locator('.projectcard').count(),1)
      await p.keyboard.press('Escape')
      await p.waitForFunction(()=>document.activeElement?.hasAttribute('data-switcher'))
      await p.locator('.card',{hasText:'keep-me'}).waitFor()
      await gear.click()
      await dialog.locator('[data-usage]').waitFor()
      await cat('任务执行记录').click()
      const search=dialog.getByPlaceholder('按标题、任务 ID、目标或标签搜索')
      await search.fill('keep-me')
      const item=dialog.getByText(/keep-me · /)
      await item.click()
      await dialog.locator('[data-scope="global"]').click()
      await dialog.getByRole('button',{name:'添加模型'}).click()
      const draft=dialog.locator('input[type=text]:visible').first()
      await draft.fill('temporary draft')
      await cat('关于 ADoing').click()
      await dialog.locator('[data-scope="project"]').click()
      assert.equal(await search.inputValue(),'keep-me')
      assert.equal(await item.locator('..').locator('input').isChecked(),false)
      await dialog.locator('[data-scope="global"]').click()
      await cat('模型与角色').click()
      assert.equal(await draft.inputValue(),'temporary draft')
      await dialog.locator('.ant-select:visible').first().click()
      await p.keyboard.press('Escape')
      await p.locator('.ant-select-dropdown:visible').waitFor({state:'hidden'})
      assert.ok(await dialog.isVisible())
      await p.screenshot({path:join(shots,'preferences.png')})
      await p.setViewportSize({width:360,height:800})
      await cat('模型与角色').press('End')
      const box=await cat('关于 ADoing').boundingBox()
      assert.ok(box.x>0 && box.x+box.width<=360)
      await p.screenshot({path:join(shots,'preferences-mobile.png')})
      await p.waitForFunction(()=>document.activeElement?.dataset.category==='关于 ADoing')
      await p.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      await p.waitForFunction(()=>document.activeElement?.hasAttribute('data-preferences'))
    })
  },
  async panel(browser, dir) {
    await service(join(dir,'data'),async({url,api})=>{
      const alpha = await api('register',{root:repo(dir,'panel-alpha')})
      const beta = await api('register',{root:repo(dir,'panel-beta')})
      await api('create',{pid:alpha.id,title:'idle',goal:'g'})
      await api('switchProject',{pid:beta.id,stopped:true})
      const p = await page(browser,url)
      p.setDefaultTimeout(6000)
      const dialogs=[]
      p.on('dialog',async d=>{dialogs.push(d.message());await d.dismiss()})
      await p.locator('button.nav',{hasText:'项目总览'}).click()
      const input=p.getByPlaceholder('查找项目名称或路径')
      await input.fill('ALPHA')
      assert.deepEqual(dialogs,[])
      const rows=p.locator('.projectcard')
      assert.equal(await rows.count(),1)
      const totals=p.locator('[data-project-totals]')
      assert.match(await totals.innerText(),/2.*1.*0/)
      assert.equal(await rows.locator('[data-runtime]').innerText(),'运行中')
      assert.equal(await rows.locator('[data-running]').innerText(),'0')
      const [other] = await Promise.all([p.context().waitForEvent('page'),rows.getByText('在新标签页打开').click()])
      await other.locator('button.proj.here',{hasText:'panel-alpha'}).waitFor()
      await other.close()
      assert.equal(await input.inputValue(),'ALPHA')
      await input.fill('no-such-project')
      await p.getByText('没有匹配的项目').waitFor()
      await input.fill(beta.root)
      assert.equal(await rows.count(),1)
      assert.equal(await rows.locator('[data-runtime]').innerText(),'已停止')
      assert.match(await totals.innerText(),/2.*1.*0/)
      await input.fill('')
      assert.equal(await rows.count(),2)
      await p.screenshot({path:join(shots,'panel.png')})
      await p.mouse.move(5,500)
      await p.setViewportSize({width:360,height:800})
      await p.waitForTimeout(300)
      assert.ok(await p.locator('.pgrid').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await p.screenshot({path:join(shots,'panel-mobile.png')})
      await p.route('**/request',route=>route.request().postDataJSON()?.op==='state'?route.abort():route.continue())
      await p.waitForFunction(()=>document.querySelector('[data-running]')?.innerText==='—',{},{timeout:14000})
      assert.equal(await rows.count(),2)
      await p.unroute('**/request')
      await p.waitForFunction(()=>document.querySelector('[data-running]')?.innerText==='0',{},{timeout:14000})
    })
  },
  async vision(browser,dir) {
    const root=repo(dir,'vision')
    const {createServer}=await import('node:http')
    const calls=[]
    const mock=createServer(async(q,r)=>{
      let body=''
      for await(const chunk of q)body+=chunk
      calls.push(JSON.parse(body))
      r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:'image accepted'}}]}))
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try {
      await service(join(dir,'data'),async({url,api})=>{
        const {id:pid}=await api('register',{root})
        const model=await api('profile',{name:'image-profile',model:'demo',base:'http://127.0.0.1:'+mock.address().port+'/v1',kind:'chat'})
        await api('roles',{plan:model.id,rolesVersion:(await api('state')).rolesVersion})
        await api('conversation',{pid,title:'vision',goal:'g'})
        const p=await page(browser,url)
        p.setDefaultTimeout(7000)
        await p.locator('button.nav',{hasText:'智能对话'}).click()
        const compose=p.locator('.compose')
        const text=compose.locator('textarea')
        const png=await p.screenshot({clip:{x:0,y:0,width:30,height:30}})
        await compose.locator('input[type=file]').setInputFiles({name:'tiny.png',mimeType:'image/png',buffer:png})
        await compose.getByText('tiny.png').waitFor()
        await text.fill('describe')
        await text.press('Enter')
        await p.locator('.ant-message-notice',{hasText:'视觉输入'}).waitFor()
        assert.equal((await api('state')).tasks[0].chat.length,0)
        assert.equal(calls.length,0)
        assert.equal(await text.inputValue(),'describe')
        await compose.getByText('tiny.png').waitFor()
        await p.screenshot({path:join(shots,'vision-refusal.png')})
        const settings=await page(browser,url)
        await settings.locator('button.nav',{hasText:'模型与角色'}).click()
        await settings.locator('article',{hasText:'image-profile'}).getByRole('button',{name:/^编\s*辑$/}).click()
        await settings.getByText('此模型支持视觉输入，允许发送图片').click()
        await settings.getByRole('button',{name:'保存配置'}).click()
        await settings.locator('article',{hasText:'image-profile'}).waitFor()
        assert.equal((await api('state')).profiles[0].vision,true)
        await text.press('Enter')
        await p.getByText('image accepted').waitFor()
        assert.equal(calls.length,1)
        assert.equal(calls[0].messages[0].content[1].image_url.url,'data:image/png;base64,'+png.toString('base64'))
        await p.waitForFunction(()=>document.querySelector('.transcript .image-attachment img')?.naturalWidth===30)
        await p.locator('.transcript').getByText('tiny.png').click()
        await p.waitForFunction(()=>document.querySelector('.ant-modal img')?.naturalWidth===30)
        await p.keyboard.press('Escape')
        await p.locator('.ant-modal').waitFor({state:'hidden'})
        const profile=(await api('state')).profiles[0]
        await api('profile',{profileId:profile.id,version:profile.version,name:profile.name,base:profile.base,kind:'chat',model:'demo',vision:false})
        await text.fill('text only')
        await text.press('Enter')
        await p.getByText('image accepted').nth(1).waitFor()
        assert.equal(typeof calls[1].messages[0].content,'string')
        assert.ok(!JSON.stringify(calls[1]).includes('data:image/'))
        await p.screenshot({path:join(shots,'vision-history.png')})
      })
    } finally {mock.close()}
  },
  async prototype(browser, dir) {
    const root = repo(dir,'prototype')
    const {createServer} = await import('node:http')
    const design = (name,text)=>'```prototype\n'+JSON.stringify({card:'home', name, files:{
      'index.html':'<p>'+text+'</p><script>parent.postMessage("unsafe","*")</script><img src="https://example.invalid/bad" onerror="alert(1)"><details><summary>Open</summary>More</details>',
      'detail.html':'<h2>detail '+text+'</h2><script>bad()</script>',
      'css/site.css':'p{color:rgb(12, 34, 56)}'
    }})+'\n```'
    const answers = [design('A','first')+'\n'+design('B','second')+'\n```diagram\n{"name":"流程","steps":["登记","人工审核","上线"]}\n```',design('A','revised')]
    const mock = createServer((q,r)=>{
      q.resume()
      q.on('end',()=>r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:answers.shift()}}]})))
    })
    await new Promise(ok=>mock.listen(0,'127.0.0.1',ok))
    try {
      await service(join(dir,'data'),async ({url,api,req})=>{
        const {id:pid}=await api('register',{root})
        const profile=await api('profile',{name:'mock',kind:'chat',model:'mock',base:'http://127.0.0.1:'+mock.address().port+'/v1'})
        await api('roles',{plan:profile.id,rolesVersion:(await api('state')).rolesVersion})
        const other=await api('conversation',{pid,title:'other',goal:'g'})
        const {id}=await api('conversation',{pid,title:'demo',goal:'g'})
        const p=await page(browser,url)
        p.setDefaultTimeout(8000)
        await p.locator('button.nav',{hasText:'智能对话'}).click()
        await p.locator('[data-session="'+id+'"] .session-open').click()
        const input=p.locator('.compose textarea')
        await input.fill('create')
        await input.press('Enter')
        const card=p.locator('[data-prototype-card]')
        const frame=card.frameLocator('iframe')
        await frame.getByText('first').waitFor()
        assert.equal(await frame.locator('script,img').count(),0)
        assert.equal(await frame.locator('p').evaluate(el=>getComputedStyle(el).color),'rgb(12, 34, 56)')
        assert.equal(await card.locator('iframe').getAttribute('sandbox'),'')
        await card.getByText('流程 · v1').click()
        await frame.locator('img').evaluate(img=>img.decode())
        const diagram=p.waitForEvent('popup')
        await card.getByText('在新窗口打开').click()
        const window=await diagram
        await window.frameLocator('iframe').locator('img').evaluate(img=>img.decode())
        await window.screenshot({path:join(shots,'diagram.png')})
        await window.close()
        await card.getByText('B · v1').click()
        await frame.getByText('second').waitFor()
        await card.getByRole('button',{name:'A · v1'}).click()
        await frame.getByText('first').waitFor()
        await input.fill('draft stays')
        await card.getByText('放大预览').click()
        const modal=p.locator('.ant-modal:visible')
        await modal.getByRole('button',{name:'detail.html'}).click()
        await modal.frameLocator('iframe').getByText('detail first').waitFor()
        const opening=p.waitForEvent('popup')
        await modal.getByText('在新窗口打开').click()
        const popup=await opening
        popup.setDefaultTimeout(8000)
        const sample=popup.frameLocator('iframe')
        await sample.getByText('detail first').waitFor()
        assert.equal(await sample.locator('script').count(),0)
        assert.equal(await popup.locator('iframe').getAttribute('sandbox'),'')
        await popup.getByText('B · v1').click()
        await sample.getByText('detail second').waitFor()
        await popup.getByText('查看说明').click()
        await popup.screenshot({path:join(shots,'preview-window.png')})
        await popup.keyboard.press('Escape')
        await popup.locator('.sample-options').waitFor({state:'hidden'})
        await popup.getByText(/预览工具/).click()
        await popup.getByText('返回对话').click()
        await modal.waitFor({state:'hidden'})
        assert.equal(await input.inputValue(),'draft stays')
        await card.getByRole('button',{name:'index.html'}).click()
        const current=async ()=>(await api('state')).tasks.find(t=>t.id===id)
        const row=await current()
        const message=row.chat.find(m=>m.designs)
        const query={id,pid,version:message.designs[0].version,message:message.id}
        const version=await api('prototype',query)
        assert((await req('prototype',{...query,id:other.id})).error)
        assert((await req('prototype',{...query,message:'wrong'})).error)
        assert((await req('prototype',{...query,pid:'other'})).error)
        const plan={id,title:'frozen',goal:'demo',plan:'- [ ] check',prototype:version,command:''}
        await api('publishPlan',{...plan,updated:row.updated})
        await input.fill('revise')
        await input.press('Enter')
        await frame.getByText('revised').waitFor()
        assert.equal(await card.count(),1)
        assert((await req('prototype',query)).error)
        const changed=await current()
        assert.equal(changed.proposals[0].prototype,version)
        assert((await req('publishPlan',{...plan,updated:changed.updated})).error)
        await card.getByText('源码').click()
        await card.locator('pre').getByText(/revised/).waitFor()
        await card.getByText('效果').click()
        await card.getByRole('button',{name:/刷\s*新/}).click()
        await frame.getByText('revised').waitFor()
        await p.screenshot({path:join(shots,'prototype.png')})
        const downloaded=p.waitForEvent('download')
        await card.getByText('导出 ZIP').click()
        const zip=join(dir,'offline.zip')
        await (await downloaded).saveAs(zip)
        execFileSync('python',['-m','zipfile','-e',zip,join(dir,'offline')])
        const offline=await browser.newContext({offline:true})
        const tab=await offline.newPage()
        const {pathToFileURL}=await import('node:url')
        await tab.goto(pathToFileURL(join(dir,'offline','index.html')).href)
        assert.equal(await tab.locator('p').innerText(),'revised')
        assert.equal(await tab.locator('script,img').count(),0)
        await tab.getByText('Open').click()
        assert.equal(await tab.locator('details').getAttribute('open'),'')
        await tab.getByRole('link',{name:'detail.html'}).click()
        await tab.getByText('detail revised').waitFor()
        assert.equal(await tab.locator('script').count(),0)
        await offline.close()
        const fresh=await api('prototype',{...query,version:changed.chat.find(m=>m.designs).designs[0].version})
        const saved=await api('publishPlan',{...plan,updated:changed.updated,prototype:fresh})
        const child=await api('launch',{...plan,prototype:fresh,proposal:saved.proposal,updated:saved.updated})
        assert.equal(child.snapshot.prototype,fresh)
        assert.equal(child.prototype,fresh)
        await p.locator('button.nav',{hasText:'任务看板'}).click()
        await p.locator('.card',{hasText:'frozen'}).click()
        const adjust=async()=>{
          await p.getByRole('button',{name:'调整目标'}).click()
          await modal.locator('[data-goal-design]').click()
          await p.locator('.ant-select-item-option',{hasText:'B · v1'}).click()
          await modal.frameLocator('[data-goal-preview] iframe').getByText('second').waitFor()
        }
        await adjust()
        const submit=modal.getByRole('button',{name:'确认变更'})
        assert(await submit.isDisabled())
        await p.locator('.ant-select-dropdown:visible').waitFor({state:'hidden'})
        await modal.locator('textarea').first().focus()
        await p.keyboard.press('Escape')
        await modal.waitFor({state:'hidden'})
        const task=async()=>(await api('state')).tasks.find(t=>t.id===child.id)
        assert.equal((await task()).prototype,fresh)
        await adjust()
        await modal.getByText(/确认将此版本/).click()
        await p.locator('.ant-select-dropdown:visible').waitFor({state:'hidden'})
        assert(await submit.isEnabled())
        await p.screenshot({path:join(shots,'goal-design.png')})
        await submit.click()
        await modal.waitFor({state:'hidden'})
        const updated=await task()
        assert.equal(JSON.parse(updated.prototype).name,'B')
        assert.equal(updated.revisions[0].prototype,fresh)
        assert.equal(updated.snapshot.prototype,fresh)
        await p.reload()
        await p.locator('button.nav',{hasText:'任务看板'}).click()
        await p.locator('.card',{hasText:'frozen'}).click()
        await p.getByText(/历史目标 ·/).click()
        await p.locator('[data-old-prototype] summary').click()
        await p.frameLocator('[data-old-prototype] iframe').getByText('revised').waitFor()
      })
    } finally {mock.close()}
  },
  async chatInput(browser, dir) {
    const root = repo(dir, 'inputs')
    const { createServer } = await import('node:http')
    const calls = []
    const mock = createServer(async (q, r) => {
      let body = ''
      for await (const chunk of q) body += chunk
      calls.push(body)
      r.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:'ack-' + calls.length}}]}))
    })
    await new Promise(ok => mock.listen(0,'127.0.0.1',ok))
    try {
      await service(join(dir,'data'),async ({url,api})=>{
        const {id:pid} = await api('register',{root})
        const base = 'http://127.0.0.1:' + mock.address().port + '/v1'
        const profile = await api('profile',{name:'mock',kind:'chat',model:'mock',base,key:'k'})
        await api('roles',{plan:profile.id,build:profile.id,rolesVersion:(await api('state')).rolesVersion})
        await api('conversation',{pid,title:'chat',goal:'g'})
        const task = await api('approve',{id:(await api('create',{pid,title:'task files',goal:'g'})).id,plan:'- [ ] check'})
        writeFileSync(join(task.path,'base.txt'),'worktree-specific')
        const p = await page(browser,url)
        p.setDefaultTimeout(6000)
        const entry = p.locator('.compose textarea')
        const attach = p.locator('.compose input[type=file]')
        await p.locator('button.nav',{hasText:'智能对话'}).click()
        await entry.fill('draft')
        await entry.press('Shift+Enter')
        assert.equal(await entry.inputValue(),'draft\n')
        await entry.fill('@base')
        await p.getByRole('option',{name:'base.txt'}).waitFor()
        await entry.press('Escape')
        assert.equal(await entry.inputValue(),'@base')
        await entry.fill('')
        await attach.setInputFiles({name:'no.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF')})
        await notice(p).getByText('不支持此附件类型').waitFor()
        await attach.setInputFiles({name:'note.html',mimeType:'text/html',buffer:Buffer.from('<b>safe text</b>')})
        await p.locator('.compose').getByText('note.html').click()
        await p.locator('.ant-modal pre').getByText('<b>safe text</b>').waitFor()
        await p.keyboard.press('Escape')
        await entry.press('Enter')
        await p.getByText('ack-1').waitFor()
        assert(calls[0].includes('safe text'))
        await p.reload()
        await p.locator('button.nav',{hasText:'智能对话'}).click()
        await p.locator('.transcript').getByText('note.html').click()
        await p.locator('.ant-modal pre').getByText('<b>safe text</b>').waitFor()
        await p.keyboard.press('Escape')
        await p.locator('button.nav',{hasText:'任务看板'}).click()
        await p.locator('.card',{hasText:'task files'}).click()
        await p.locator('.ant-drawer .ant-segmented').getByText('讨论',{exact:true}).click()
        await entry.fill('inspect @ba')
        await p.getByRole('option',{name:'base.txt'}).waitFor()
        await p.screenshot({path:join(shots,'chat-input.png')})
        await entry.press('Tab')
        assert.equal(await entry.inputValue(),'inspect ')
        await entry.press('Control+Enter')
        await p.locator('.ant-drawer').getByText('ack-2',{exact:true}).waitFor()
        assert.equal(calls.length,2)
        assert(calls[1].includes('worktree-specific'))
        await p.locator('.ant-drawer').getByRole('button',{name:'base.txt'}).click()
        await p.locator('.ant-modal pre').getByText('worktree-specific').waitFor()
      })
    } finally { mock.close() }
  },
  async chat4(browser, dir) {
    const root = repo(dir, 'sessions')
    await service(join(dir, 'data'), async ({ url, api }) => {
      const { id: pid } = await api('register', { root })
      const create = title => api('conversation', { pid, title, goal: 'g' })
      const first = await create('oldest')
      const mid = await create('middle')
      const last = await create('latest')
      const p = await page(browser, url)
      await p.locator('button.nav', {hasText:'智能对话'}).click()
      const row = t => p.locator('[data-session="' + t.id + '"]')
      const ask = t => row(t).locator('[data-delete-session]').click()
      const yes = p.locator('[data-delete-yes]')
      const text = p.locator('.compose textarea')
      await row(mid).locator('.session-open').click()
      await text.fill('draft middle')
      await ask(mid)
      await yes.focus()
      await p.keyboard.press('Escape')
      await yes.waitFor({state:'detached'})
      assert.equal(await text.inputValue(), 'draft middle')
      await ask(last)
      await p.locator('[data-delete-no]').click()
      assert.equal((await api('state')).tasks.length, 3)
      await p.screenshot({path:join(shots,'chat4-list.png')})
      await ask(mid)
      await yes.click()
      await row(mid).waitFor({state:'detached'})
      await row(first).locator('.session-open:focus').waitFor({timeout:3000})
      assert.equal(await p.locator('.thread .truncate').first().innerText(), 'oldest')
      assert.equal(await p.evaluate(id => sessionStorage.getItem('main-draft-' + id),mid.id),null)
      await p.keyboard.press('Tab')
      assert(await row(first).locator('[data-copy-session]:focus').count())
      await text.fill('keep draft')
      const search = p.getByPlaceholder('搜索会话')
      await search.fill('latest')
      await ask(last)
      await p.screenshot({path:join(shots,'chat4-confirm.png')})
      await yes.click()
      await p.locator('.session-results:focus').waitFor({timeout:3000})
      assert.equal(await search.inputValue(), 'latest')
      assert.equal(await text.inputValue(), 'keep draft')
      await p.keyboard.press('Tab')
      await p.keyboard.press('Enter')
      await ask(first)
      await yes.click()
      await notice(p).getByText(/最后一个 Main/).waitFor()
      assert.equal(await text.inputValue(), 'keep draft')
      await p.reload()
      await p.locator('button.nav', {hasText:'智能对话'}).click()
      await row(first).waitFor()
      assert.equal(await p.locator('[data-session]').count(), 1)
      assert.equal(await text.inputValue(), 'keep draft')
    })
  },
  async r04(browser, dir) {
    const root = repo(dir, 'models')
    await service(join(dir, 'data'), async ({ url, api }) => {
      await api('register', { root })
      const first = await api('profile', { name: 'first', kind: 'chat', model: 'm0', base: 'http://127.0.0.1:9/v1', key: 'sk-1' })
      const a = await page(browser, url)
      const b = await page(browser, url)
      for (const p of [a, b]) {
        await p.locator('button.nav', { hasText: '模型与角色' }).click()
        await p.locator('article', { hasText: 'first' }).getByRole('button', { name: /^编\s?辑$/ }).click()
      }
      await a.locator('#profile-model').fill('tab-one')
      await b.locator('#profile-model').fill('tab-two')
      await a.getByRole('button', { name: '保存配置' }).click()
      await a.locator('article', { hasText: 'tab-one' }).waitFor()
      // Client B now holds a stale version: it is warned, its save is refused and its input stays.
      await b.getByRole('button', { name: '保存配置' }).click()
      await b.locator('.ant-message-notice', { hasText: '其他窗口修改' }).waitFor()
      await b.locator('.ant-alert', { hasText: '模型配置已被其他窗口修改' }).waitFor()
      assert.equal(await b.locator('#profile-model').inputValue(), 'tab-two')
      await b.screenshot({ path: join(shots, 'r04-stale.png') })
      let s = await api('state')
      assert.equal(s.profiles.length, 1)
      assert.equal(s.profiles[0].model, 'tab-one')
      // Reloading takes the latest version; the next save goes through.
      await b.getByRole('button', { name: '重新读取', exact: true }).click()
      await b.locator('#profile-model').fill('tab-two')
      await b.getByRole('button', { name: '保存配置' }).click()
      await b.locator('article', { hasText: 'tab-two' }).waitFor()
      // The only connection cannot be deleted; the dialog explains why.
      await b.locator(`[data-profile-remove="${first.id}"]`).click()
      await b.getByText('最后一条连接须先添加替代').first().waitFor()
      assert(await b.locator('[data-remove-profile]').isDisabled())
      await b.keyboard.press('Escape')
      // A second connection: deletion needs the explicit tick, then it is gone after reload.
      const second = await api('profile', { name: 'second', kind: 'chat', model: 'm2', base: 'http://127.0.0.1:9/v1', key: 'sk-2' })
      await b.reload()
      await b.locator('button.nav', { hasText: '模型与角色' }).click()
      await b.locator(`[data-profile-remove="${second.id}"]`).click()
      const ok = b.locator('[data-remove-profile]')
      assert(await ok.isDisabled())
      await b.locator('[data-confirm-remove]').click()
      await delay(500)
      await b.screenshot({ path: join(shots, 'r04-remove.png') })
      await ok.click()
      await b.locator('.ant-message-notice', { hasText: '已删除连接' }).waitFor()
      // The old form of the deleted connection cannot bring it back.
      s = await api('state')
      assert.deepEqual(s.profiles.map((p) => p.id), [first.id])
      await a.reload()
      await a.locator('button.nav', { hasText: '模型与角色' }).click()
      assert.equal(await a.locator('article', { hasText: 'second' }).count(), 0)
      await a.close()
      await b.close()
    })
    // Re-entering after a restart shows the saved result.
    await service(join(dir, 'data'), async ({ url, api }) => {
      const s = await api('state')
      assert.equal(s.profiles[0].model, 'tab-two')
      const p = await page(browser, url)
      await p.locator('button.nav', { hasText: '模型与角色' }).click()
      await p.locator('article', { hasText: 'tab-two' }).waitFor()
      await p.close()
    })
  },
  async r05(browser, dir) {
    // Without Git on PATH the service explains what to do and exits before serving.
    const child = spawn(binary, [], {
      env: { ...process.env, PATH: join(process.env.SystemRoot || 'C:\Windows', 'System32'), ADOING_DESKTOP_HOME: join(dir, 'nogit'), ADOING_PORT: '0' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (b) => (stderr += b))
    const [code] = await once(child, 'exit')
    assert.equal(code, 2, stderr)
    assert.match(stderr, /未找到 Git.*2\.43\.0/s)
    const root = repo(dir, 'identity')
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pid = (await api('register', { root })).id
      await api('create', { pid, title: 'kept-task', goal: 'g' })
      const p = await page(browser, url)
      await p.locator('button.nav', { hasText: '项目总览' }).click()
      const card = p.locator('.projectcard', { hasText: 'identity' })
      await card.waitFor()
      assert.equal(await card.locator('[data-remove-project]').count(), 0, '运行中不显示移除')
      await card.getByRole('button', { name: '停止项目' }).click()
      await p.locator('.ant-modal-confirm').getByRole('button', { name: /^确\s?定$/ }).click()
      await card.locator('[data-remove-project]').click()
      await p.locator('.ant-modal-confirm').getByRole('button', { name: /^确\s?定$/ }).click()
      await p.locator('.ant-message-notice', { hasText: '已从列表移除' }).waitFor()
      assert.equal(await p.locator('.projectcard', { hasText: 'identity' }).count(), 0)
      assert(readFileSync(join(root, 'base.txt'), 'utf8') === 'ok')
      const back = await api('register', { root })
      assert.equal(back.id, pid, '重新登记恢复原 ID')
      await p.reload()
      await p.locator('button.nav', { hasText: '项目总览' }).click()
      await p.locator('.projectcard', { hasText: 'identity' }).locator('.project-name').click()
      await p.locator('.card', { hasText: 'kept-task' }).waitFor()
      await p.screenshot({ path: join(shots, 'r05-restored.png') })
      await p.close()
    })
  },
  async r06(browser, dir) {
    const roots = [repo(dir, 'alpha'), repo(dir, 'beta')]
    await service(join(dir, 'data'), async ({ url, api, req }) => {
      const runs = []
      for (const [i, root] of roots.entries()) {
        const pid = (await api('register', { root })).id
        const t = await api('create', { pid, title: 'job' + i, goal: 'g' })
        const w = await api('approve', { id: t.id, plan: '- [ ] a' })
        writeFileSync(join(w.path, 'n.txt'), String(i))
        const ms = i === 0 ? 60000 : 3000
        const name = 'r06-' + i
        const c = await api('submit', { id: w.id, command: `node -e "require('fs').writeFileSync('../${name}.started','1');setTimeout(()=>{},${ms})"` })
        await api('check', { id: w.id })
        runs.push({ pid, w: c, marker: join(w.path, '..', name + '.started') })
      }
      for (let i = 0; i < 200 && !runs.every((r) => existsSync(r.marker)); i++) await delay(50)
      const p = await page(browser, url)
      await p.locator('button.nav', { hasText: '项目总览' }).click()
      const card = p.locator('.projectcard', { hasText: 'alpha' })
      assert.equal(await card.locator('[data-running]').innerText(),'1')
      // Cancelling the confirmation changes nothing.
      await card.getByRole('button', { name: '停止运行' }).click()
      await p.locator('.ant-modal-confirm').getByRole('button', { name: /^取\s?消$/ }).click()
      await p.locator('.ant-modal-confirm').waitFor({ state: 'detached' })
      assert.notEqual((await api('state')).projects.find((x) => x.id === runs[0].pid).stopped, true, '取消不改变状态')
      await card.getByRole('button', { name: '停止运行' }).click()
      await p.locator('.ant-modal-confirm').getByRole('button', { name: /^确\s?定$/ }).click()
      const sw = card.locator('[data-project-switch]')
      await p.waitForFunction((el) => /启动项目|停止中/.test(el.textContent), await sw.elementHandle())
      const seenStopping = /停止中/.test(await sw.textContent())
      await card.getByRole('button', { name: '启动项目' }).waitFor({ timeout: 20000 })
      const s = await api('state')
      const a = s.tasks.find((t) => t.id === runs[0].w.id)
      assert.equal(a.busy, '')
      assert.equal(a.paused, true)
      assert.equal(s.projects.find((x) => x.id === runs[0].pid).stopping, false)
      for (let i = 0; i < 100; i++) {
        const b = (await api('state')).tasks.find((t) => t.id === runs[1].w.id)
        if (!b.busy) {
          assert.equal(b.passed, runs[1].w.sha, 'B 正常完成')
          break
        }
        await delay(100)
      }
      await card.getByRole('button', { name: '启动项目' }).click()
      await card.getByRole('button', { name: '停止项目' }).waitFor()
      await p.screenshot({ path: join(shots, 'r06-restarted.png') })
      console.error('r06 stopping state observed in UI:', seenStopping)
      await p.close()
    })
  },
  async r07(browser, dir) {
    const root = repo(dir, 'replay')
    await service(join(dir, 'data'), async ({ url, api, req }) => {
      const pid = (await api('register', { root })).id
      const t = await api('create', { pid, title: 'replay-me', goal: 'g' })
      const p = await page(browser, url)
      const seen = []
      let captured
      // The first removal reaches the service, then its response is lost on the way back.
      await p.route('**/request', async (route) => {
        const body = route.request().postDataJSON()
        if (body.op === 'trash' || body.op === 'trashStatus') seen.push(body.op)
        if (body.op === 'trash' && !captured) {
          captured = body
          await route.fetch()
          return route.abort('connectionreset')
        }
        return route.continue()
      })
      const open = async () => {
        await p.locator('.card', { hasText: 'replay-me' }).click()
        await p.getByRole('button', { name: '移到回收站' }).click()
        await p.locator('.ant-popconfirm').getByRole('button', { name: /^确\s?定$|^OK$/ }).click()
      }
      await open()
      await p.locator('.ant-message-notice', { hasText: '已移入回收站' }).waitFor()
      assert.deepEqual(seen, ['trash', 'trashStatus'], '只发一次 trash 和一次 trashStatus')
      assert.equal(await p.locator('.card', { hasText: 'replay-me' }).count(), 0)
      assert(captured.request && captured.life === 0)
      await api('restore', { pid, id: t.id })
      // Replaying the original request after the restore does not move the task again.
      const replay = await req('trash', captured)
      assert.match(replay.error, /已处理/)
      assert.equal((await api('state')).tasks.find((x) => x.id === t.id).deleted, null)
      await p.reload()
      await p.locator('.card', { hasText: 'replay-me' }).waitFor()
      // A new explicit removal still works.
      seen.length = 0
      await open()
      await p.locator('.ant-message-notice', { hasText: '已移入回收站' }).waitFor()
      assert.deepEqual(seen, ['trash'])
      assert((await api('trashStatus', { pid, id: t.id })).deleted)
      await p.screenshot({ path: join(shots, 'r07-removed-again.png') })
      await p.close()
    })
  },
  async r08(browser, dir) {
    const roots = [repo(dir, 'alpha'), repo(dir, 'beta')]
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pa = (await api('register', { root: roots[0] })).id
      const pb = (await api('register', { root: roots[1] })).id
      await api('conversation', { pid: pa, title: 'conv-one', goal: 'g' })
      await api('conversation', { pid: pa, title: 'conv-two', goal: 'g' })
      await api('conversation', { pid: pb, title: 'conv-beta', goal: 'g' })
      const p = await page(browser, url)
      const project = (name) => p.locator('button.proj', { hasText: name })
      const conversation = (name) => p.locator('button', { has: p.locator('b', { hasText: name }) })
      const compose = p.locator('.compose')
      const text = compose.locator('textarea')
      const warning = p.locator('.ant-modal-confirm', { hasText: '有未发送的附件' })
      await project('alpha').click()
      await p.locator('button.nav', { hasText: '智能对话' }).click()
      await conversation('conv-one').click()
      await text.fill('draft text')
      await compose.locator('input[type=file]').setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
      await compose.locator('.ant-tag', { hasText: 'note.txt' }).waitFor()
      // The files belong to a conversation that is not the current one when leaving.
      await conversation('conv-two').click()
      await project('beta').click()
      await warning.waitFor()
      await delay(500)
      await p.screenshot({ path: join(shots, 'r08-warning.png') })
      await warning.getByRole('button', { name: '留在此项目' }).click()
      await warning.waitFor({ state: 'detached' })
      await conversation('conv-one').click()
      await compose.locator('.ant-tag', { hasText: 'note.txt' }).waitFor()
      assert.equal(await text.inputValue(), 'draft text')
      // Another tab can be opened on the target project while this page keeps its files.
      await project('beta').click()
      const [tab] = await Promise.all([p.context().waitForEvent('page'), warning.locator('[data-open-tab]').click()])
      await tab.locator('button.proj.here', { hasText: 'beta' }).waitFor()
      await tab.close()
      assert.equal(await compose.locator('.ant-tag', { hasText: 'note.txt' }).count(), 1)
      await p.locator('button.nav', { hasText: '项目总览' }).click()
      await warning.waitFor()
      await warning.getByRole('button', { name: '留在此项目' }).click()
      await warning.waitFor({ state: 'detached' })
      assert.equal(await compose.locator('.ant-tag', { hasText: 'note.txt' }).count(), 1)
      // Leaving anyway: files go, text stays; other projects never see them.
      await project('beta').click()
      await warning.getByRole('button', { name: '仍然离开' }).click()
      await p.locator('button.nav', { hasText: '智能对话' }).click()
      await conversation('conv-beta').click()
      assert.equal(await compose.locator('.ant-tag', { hasText: 'note.txt' }).count(), 0)
      await compose.locator('textarea').fill('beta text only')
      await project('alpha').click()
      assert.equal(await warning.count(), 0, '纯文字草稿不提示')
      await p.locator('button.nav', { hasText: '智能对话' }).click()
      await conversation('conv-one').click()
      assert.equal(await text.inputValue(), 'draft text')
      assert.equal(await compose.locator('.ant-tag', { hasText: 'note.txt' }).count(), 0)
      await p.close()
    })
  },
  async r09(browser, dir) {
    const root = repo(dir, 'narrow')
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pid = (await api('register', { root })).id
      const titles = {
        zh: '更新审核说明并核对窄屏下的长标题显示是否正常可读以及按钮是否互不遮挡',
        en: 'Update the review notes and check that long titles stay readable on narrow screens',
      }
      for (const title of Object.values(titles)) {
        const w = await api('approve', { id: (await api('create', { pid, title, goal: 'g' })).id, plan: '- [ ] a' })
        writeFileSync(join(w.path, title.length + '.txt'), title)
        await api('submit', { id: w.id, command: '' })
      }
      for (const [lang, title] of Object.entries(titles)) {
        const p = await page(browser, url, { width: 360, height: 800 }, lang)
        await delay(1000)
        await p.screenshot({ path: join(shots, `r09-board-${lang}.png`) })
        await p.locator('.card', { hasText: title.slice(0, 12) }).click()
        const drawer = p.locator('.ant-drawer-section')
        await drawer.waitFor()
        await delay(400)
        const box = await drawer.locator('.ant-drawer-title .title').boundingBox()
        assert(box.width > 200, `${lang} 标题宽度 ${box.width}`)
        const pairName = lang === 'zh' ? '原 TaskLead 对话' : 'Original TaskLead conversation'
        const pairBtn = drawer.locator('.ant-drawer-extra').getByRole('button', { name: pairName })
        // Real clicks only: Playwright refuses if anything covers the target.
        await drawer.locator('[data-more-actions]').click()
        await drawer.locator('.drawerActions').waitFor()
        await drawer.locator('[data-more-actions]').click()
        const scroller = drawer.locator('.ant-drawer-body')
        await scroller.evaluate((el) => (el.scrollTop = 120))
        const before = await scroller.evaluate((el) => el.scrollTop)
        await pairBtn.click()
        const side = drawer.locator('.pairSide')
        await side.waitFor()
        const draft = side.locator('textarea').first()
        await draft.fill('keep this draft')
        await p.screenshot({ path: join(shots, `r09-360-${lang}-pair.png`) })
        await side.getByRole('button', { name: lang === 'zh' ? /返回成果|返\s?回/ : /Back to results/ }).click()
        await side.waitFor({ state: 'hidden' })
        assert.equal(await scroller.evaluate((el) => el.scrollTop), before, '阅读位置恢复')
        assert(await pairBtn.evaluate((el) => el === document.activeElement), '焦点回到对话按钮')
        await pairBtn.click()
        assert.equal(await side.locator('textarea').first().inputValue(), 'keep this draft', '草稿保留')
        await p.keyboard.press('Escape')
        await side.waitFor({ state: 'hidden' })
        assert(await drawer.isVisible(), 'Esc 先收起对话，不关闭详情')
        await p.screenshot({ path: join(shots, `r09-360-${lang}.png`) })
        await drawer.locator('.ant-drawer-close').click()
        await drawer.waitFor({ state: 'hidden' })
        await p.close()
      }
      // Wide screens keep evidence and conversation side by side.
      const p = await page(browser, url, { width: 1400, height: 900 })
      await p.locator('.card', { hasText: titles.zh.slice(0, 12) }).click()
      await p.locator('.ant-drawer-extra').getByRole('button', { name: '原 TaskLead 对话' }).click()
      // Sample both panels in the same frame after the drawer has opened.
      await p.locator('.pairSide').waitFor()
      await p.waitForFunction(() => {
        const main = document.querySelector('.pairMain')?.getBoundingClientRect()
        const side = document.querySelector('.pairSide')?.getBoundingClientRect()
        return main?.width > 0 && side?.width > 0 && side.left >= main.right - 2
      }, null, { timeout: 5000 })
      await p.screenshot({ path: join(shots, 'r09-wide.png') })
      await p.close()
    })
  },
  async r10(browser, dir) {
    const root = repo(dir, 'deliver')
    const sh = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pid = (await api('register', { root }))
      const w = await api('approve', { id: (await api('create', { pid: pid.id, title: '新增交付说明', goal: 'g' })).id, plan: '- [ ] a' })
      writeFileSync(join(w.path, 'added.txt'), 'delivered')
      const c = await api('submit', { id: w.id, command: '' })
      await api('step', { id: w.id, index: 0 })
      // Unrelated local edit plus an overlapping untracked file in the user's checkout.
      writeFileSync(join(root, 'base.txt'), 'user edit')
      writeFileSync(join(root, 'added.txt'), 'mine')
      const p = await page(browser, url)
      await p.locator('.card', { hasText: '新增交付说明' }).click()
      const approve = p.getByRole('button', { name: '批准并合并' })
      await approve.click()
      await p.locator('.ant-modal-confirm').getByRole('button', { name: /^确\s?认$/ }).click()
      await p.locator('.ant-message-notice', { hasText: '重叠' }).waitFor()
      assert.equal(readFileSync(join(root, 'added.txt'), 'utf8'), 'mine')
      assert.equal(sh('rev-parse', 'HEAD'), c.base)
      rmSync(join(root, 'added.txt'))
      await approve.click()
      await p.locator('.ant-modal-confirm').getByRole('button', { name: /^确\s?认$/ }).click()
      await p.locator('.ant-drawer-title', { hasText: '已完成' }).waitFor()
      assert.equal(readFileSync(join(root, 'base.txt'), 'utf8'), 'user edit', '无关改动保留')
      assert.equal(sh('log', '--first-parent', '-1', '--format=%s'), 'docs: 新增交付说明')
      const done = (await api('state')).tasks.find((t) => t.id === w.id)
      assert.equal(sh('rev-parse', 'HEAD'), done.merged)
      await p.getByRole('button', { name: /验收历史/ }).click()
      await p.locator('[data-merge-link]', { hasText: done.merged.slice(0, 12) }).first().waitFor()
      await delay(400)
      await p.screenshot({ path: join(shots, 'r10-history.png') })
      await p.close()
    })
  },
  async r11(browser, dir) {
    const root = repo(dir, 'notices')
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pid = (await api('register', { root })).id
      const w = await api('approve', { id: (await api('create', { pid, title: 'twice', goal: 'g' })).id, plan: '- [ ] a' })
      writeFileSync(join(w.path, 'x.txt'), 'x')
      const first = await api('submit', { id: w.id, command: '' })
      await api('revise', { id: w.id, body: 'again' })
      const second = await api('submit', { id: w.id, command: '' })
      assert.notEqual(first.submission, second.submission)
      const open = async (p) => {
        await p.getByRole('button', { name: /项目消息/ }).click()
        await p.locator('.inboxRow').first().waitFor()
      }
      const dot = (p) => p.locator('header .ant-badge-dot')
      const a = await page(browser, url)
      await open(a)
      // Jumping to the older review opens that submission and does not mark anything read.
      await a.locator(`[data-notice="review/${first.submission}"]`).click()
      const history = a.locator('.ant-modal', { hasText: '验收历史' })
      await history.waitFor()
      assert.match(await history.locator('.ant-select-content, .ant-select-selection-item').first().textContent(), /#1/)
      await delay(400)
      await a.screenshot({ path: join(shots, 'r11-old-version.png') })
      await history.locator('.ant-modal-close').click()
      await history.waitFor({ state: 'hidden' })
      await a.locator('.ant-drawer-close').click()
      await a.locator('.ant-drawer-section').waitFor({ state: 'hidden' })
      assert.equal(await dot(a).count(), 1, '查看与跳转不标为已读')
      await open(a)
      await a.locator('[data-read-all]').click()
      await dot(a).waitFor({ state: 'detached' })
      await a.reload()
      await a.locator('header').waitFor()
      await delay(800)
      assert.equal(await dot(a).count(), 0, '刷新后保持已读')
      // Another browser profile keeps its own read state.
      const b = await page(browser, url)
      await b.locator('header').waitFor()
      await delay(800)
      assert.equal(await dot(b).count(), 1, '其他浏览器独立')
      // When the browser refuses storage, the mark applies to this page only and says so.
      const context = await browser.newContext()
      await context.addInitScript(() => {
        localStorage.setItem('adoing.language', 'zh')
        localStorage.setItem('adoing.onboarding', 'skipped')
        const set = Storage.prototype.setItem
        Storage.prototype.setItem = function (k, v) {
          if (String(k).startsWith('adoing.read.')) throw new DOMException('denied', 'QuotaExceededError')
          return set.call(this, k, v)
        }
      })
      const c = await context.newPage()
      await c.goto(url)
      await open(c)
      await c.locator('[data-read-all]').click()
      await c.locator('[data-read-unsaved]').waitFor()
      await dot(c).waitFor({ state: 'detached' })
      await c.screenshot({ path: join(shots, 'r11-unsaved.png') })
      for (const p of [a, b, c]) await p.close()
    })
  },
  async board(browser, dir) {
    const root = repo(dir, 'board')
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pid = (await api('register', { root })).id
      const done = []
      for (let i = 0; i < 7; i++) {
        const w = await api('approve', { id: (await api('create', { pid, title: 'Done task ' + i, goal: 'g' })).id, plan: '- [ ] a' })
        writeFileSync(join(w.path, `d${i}.txt`), String(i))
        const c = await api('submit', { id: w.id, command: '' })
        await api('step', { id: w.id, index: 0 })
        await api('merge', { id: w.id, sha: c.sha, submission: c.submission })
        done.push(w.id)
      }
      const a = await api('create', { pid, title: 'Alpha login fix', goal: 'g' })
      await api('tags', { id: a.id, updated: a.updated, tags: ['ui', 'urgent'] })
      const b = await api('create', { pid, title: 'Beta report', goal: 'g' })
      await api('tags', { id: b.id, updated: b.updated, tags: ['ui'] })
      const p = await page(browser, url)
      const lane = (k) => p.locator('.lane.' + k)
      await lane('done').locator('.card').first().waitFor()
      assert.equal(await lane('done').locator('.count').textContent(), '7', '列头计数不受折叠影响')
      assert.equal(await lane('done').locator('.card').count(), 5, '默认显示最近 5 条')
      assert.match(await lane('done').locator('.card').first().textContent(), /Done task 6/, '按交付时间从新到旧')
      await lane('done').locator('[data-done-fold]').click()
      assert.equal(await lane('done').locator('.card').count(), 7)
      // Ctrl+K focuses search; title/ID/tag partial match; tag click is exact and intersects.
      await p.locator('h2').first().click()
      await p.keyboard.press('Control+K')
      assert(await p.locator('[data-board-search]').evaluate((el) => el === document.activeElement), 'Ctrl+K 聚焦搜索')
      await p.keyboard.type('URG')
      assert.equal(await p.locator('.card').count(), 1, '按标签文字部分匹配')
      await p.keyboard.press('Escape')
      assert.equal(await p.locator('.lane.draft .card').count(), 2)
      await p.locator('.lane.draft [data-tag="ui"]').first().click()
      assert.equal(await p.locator('.card').count(), 2, '精确标签筛选')
      await p.locator('[data-board-search]').fill('beta')
      assert.equal(await p.locator('.card').count(), 1, '标签与文字取交集')
      await p.locator('[data-board-search]').fill(a.id.slice(2, 12))
      assert.equal(await p.locator('.card').count(), 1)
      assert.match(await p.locator('.card').textContent(), /Alpha/, '按 ID 片段搜索')
      await p.screenshot({ path: join(shots, 'board-filtered.png') })
      await p.locator('[data-board-filters]').getByRole('button', { name: /清除全部/ }).click()
      assert.equal(await p.locator('.lane.done .card').count(), 7, '清除后恢复展开状态')
      assert.equal(await p.locator('.card code').count(), 0, '卡片不显示任务 ID')
      await p.reload()
      await lane('done').locator('.card').first().waitFor()
      assert.equal(await lane('done').locator('.card').count(), 5, '刷新后恢复折叠')
      assert.equal(await p.locator('[data-board-search]').inputValue(), '', '刷新后重置筛选')
      // Detail shows the full ID and the cumulative-time label.
      await p.locator('.lane.draft .card', { hasText: 'Alpha' }).click()
      await p.locator('.ant-drawer-section').getByText(a.id).waitFor()
      assert.match(await p.locator('[data-detail-elapsed]').textContent(), /尚未开始/)
      await p.close()
    })
  },
  async branches(browser,dir) {
    const root=repo(dir,'branches')
    await service(join(dir,'data'),async({url,api})=>{
      const {id:pid}=await api('register',{root})
      const t=await api('create',{pid,title:'task-link',goal:'g'})
      const w=await api('approve',{id:t.id,plan:'- [ ] check'})
      const p=await page(browser,url)
      p.setDefaultTimeout(7500)
      const enter=async()=>{
        await p.locator('button.nav',{hasText:'项目演进'}).click()
        await p.locator('[data-work-card]').waitFor()
      }
      const leave=()=>p.locator('button.nav',{hasText:'任务看板'}).click()
      await enter()
      const card=p.locator('[data-work-card]')
      assert.equal(await card.getAttribute('data-link'),'none')
      assert.match(await card.innerText(),/暂无独立提交/)
      await leave()
      const git=(cwd,...args)=>execFileSync('git',['-c','user.email=l@example.invalid','-c','user.name=L',...args],{cwd,stdio:'pipe'})
      git(w.path,'commit','--allow-empty','-m','task revision')
      await enter()
      await p.locator('[data-link=git]').waitFor()
      assert.match(await card.innerText(),/未汇入/)
      await p.getByRole('button',{name:'适应画布'}).click()
      await p.screenshot({path:join(shots,'branch.png')})
      await leave()
      git(root,'merge','--ff-only',w.ref)
      await enter()
      assert.match(await card.innerText(),/已汇入当前分支/)
      await leave()
      git(root,'worktree','remove',w.path)
      git(root,'branch','-d',w.ref)
      await enter()
      assert.match(await card.innerText(),/分支已删除/)
      const canvas=p.locator('.tracks')
      const surface=canvas.locator('.history-surface')
      assert.equal(await canvas.getAttribute('tabindex'),'0')
      await canvas.focus()
      await p.keyboard.press('ArrowDown')
      assert.ok(await card.locator('button').evaluate(el=>el===document.activeElement))
      await p.keyboard.press('+')
      await p.waitForFunction(()=>document.querySelector('.history-surface').style.zoom==='1.15')
      await p.keyboard.press('Enter')
      await p.locator('.ant-drawer-title',{hasText:'task-link'}).waitFor()
      await p.keyboard.press('Escape')
      await p.locator('.ant-drawer-title').waitFor({state:'hidden'})
      await p.waitForFunction(()=>document.activeElement.closest('[data-work-card]'))
      assert.equal(await surface.evaluate(el=>el.style.zoom),'1.15')
      await p.setViewportSize({width:360,height:760})
      await p.keyboard.press('Home')
      await p.waitForFunction(()=>document.querySelector('.history-surface').style.zoom==='1')
      await p.waitForFunction(()=>{
        const a=document.activeElement.getBoundingClientRect(), b=document.querySelector('.tracks').getBoundingClientRect()
        return a.left>=b.left&&a.right<=b.right&&a.width>140
      })
      await p.screenshot({path:join(shots,'timeline-keyboard.png')})
    })
  },
  async evolution(browser, dir) {
    const root = repo(dir, 'history')
    for (let i = 0; i < 130; i++)
      execFileSync('git', ['-c', 'user.email=l@example.invalid', '-c', 'user.name=L', 'commit', '--allow-empty', '-q', '-m', 'c' + i], { cwd: root })
    await service(join(dir, 'data'), async ({ url, api }) => {
      await api('register', { root })
      const p = await page(browser, url)
      await p.locator('button.nav', { hasText: '项目演进' }).click()
      await p.locator('.commit').first().waitFor()
      assert.equal(await p.locator('.commit').count(), 120)
      const canvas=p.locator('.tracks')
      await canvas.focus()
      await p.keyboard.press('PageDown')
      await p.waitForFunction(()=>document.querySelector('.tracks').scrollTop>200)
      const pos=await canvas.boundingBox()
      const x=pos.x+100,y=pos.y+120
      await p.mouse.move(x,y)
      const point=()=>p.locator('.history-surface').evaluate((el,y)=>(y-el.getBoundingClientRect().top)/Number(el.style.zoom),y)
      const old=await point()
      await p.mouse.wheel(0,-100)
      await p.waitForFunction(()=>document.querySelector('.history-surface').style.zoom==='1.1')
      assert.ok(Math.abs(old-await point())<3,'pointer zoom slipped')
      await p.getByRole('button',{name:'回到最新'}).click()
      await p.waitForFunction(()=>document.querySelector('.tracks').scrollTop===0&&document.querySelector('.history-surface').style.zoom==='1')
      await p.locator('[data-history-more]').click()
      await p.waitForFunction(() => document.querySelectorAll('.commit').length === 131)
      assert.match(await p.locator('[data-history-count]').textContent(), /131/)
      assert.equal(await p.locator('[data-history-more]').count(), 0, '全部读完后不再显示加载')
      await p.close()
    })
  },
  async members(browser,dir){
    const root=repo(dir,'members')
    const home=join(dir,'data')
    await service(home,async({api})=>{
      const {id:pid}=await api('register',{root})
      await api('create',{pid,title:'member-test',goal:'check'})
    })
    const file=join(home,'workspace.json')
    const data=JSON.parse(readFileSync(file,'utf8'))
    const t=data.tasks.find(t=>t.title==='member-test')
    t.modelActivity=Array.from({length:6},(_,i)=>({
      id:'req-'+i,actorId:'run-'+i,actor:i===4?'负责人':'Worker',
      provider:'Mock',model:'model-'+i,status:'completed',phases:[],start:Date.now()
    }))
    t.events=t.modelActivity.map(({actorId,id},i)=>({
      actorId,attemptId:id,at:Date.now(),seq:i+1,
      text:'sample-'+i+'\n'+'文'.repeat(20001),
      ...(i===2?{publicChars:20001}:i===1?{publicChars:20000}:{})
    }))
    writeFileSync(file,JSON.stringify(data))
    await service(home,async({url})=>{
      const p=await page(browser,url,{width:1000,height:800})
      p.setDefaultTimeout(6000)
      await p.locator('.card',{hasText:'member-test'}).click()
      await p.locator('.ant-segmented-item',{hasText:'运行记录'}).click()
      const member=p.locator('[data-member]')
      assert.equal(await member.first().getAttribute('data-member'),'run-4')
      assert.equal(await p.locator('.logrow',{hasText:'模型输出异常长'}).count(),1)
      await p.getByRole('button',{name:'下一组成员'}).click()
      assert.ok(await p.locator('.member-list').evaluate(el=>el.scrollTop>0))
      const pick=p.locator('[data-log-filter="run-2"]')
      await pick.focus()
      await p.keyboard.press('Enter')
      const row=p.locator('.logrow')
      assert.equal(await row.count(),1)
      assert.equal(await row.getAttribute('data-seq'),'3')
      await row.click()
      const reading=p.locator('[data-log-reading]')
      await reading.getByText(/Mock · model-2/).waitFor()
      assert.equal(await reading.locator('pre').isVisible(),false)
      await reading.locator('summary').click()
      assert.equal(await reading.locator('pre').textContent(),t.events[2].text)
      await p.locator('[data-log-back]').click()
      await p.waitForFunction(()=>document.activeElement.dataset.seq==='3')
      await p.screenshot({path:join(shots,'member-id.png')})
      await p.close()
    })
  },
  async biglog(browser,dir){
    const root=repo(dir,'benchmark')
    const home=join(dir,'data')
    await service(home,async({api})=>{
      const {id:pid}=await api('register',{root})
      await api('create',{pid,title:'benchmark-task',goal:'read the most recent log'})
    })
    // This fixture is generated inside the scenario's temporary home with the service stopped.
    const file=join(home,'workspace.json')
    const data=JSON.parse(readFileSync(file,'utf8'))
    const task=data.tasks.find(t=>t.title==='benchmark-task')
    task.events=Array.from({length:500},(_,i)=>({
      actorId:'worker-'+(i%3),at:Date.now()-500+i,seq:i+1,
      text:('event '+(i+1)+' ').padEnd(1200,'X')
    }))
    writeFileSync(file,JSON.stringify(data))
    await service(home,async({url})=>{
      const p=await page(browser,url,{width:1440,height:1000})
      const card=p.locator('.card',{hasText:'benchmark-task'})
      const close=p.locator('.ant-drawer-close')
      const run=p.locator('.ant-drawer .ant-segmented-item',{hasText:'运行记录'})
      const latest=p.locator('[data-log-list] [data-seq="500"]')
      const frame=()=>p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now())))))
      async function measure(trigger,until){
        await trigger.evaluate(el=>el.addEventListener('click',()=>window.activation=performance.now(),{once:true,capture:true}))
        await trigger.click()
        await until()
        const end=await frame()
        return Math.round(end-await p.evaluate(()=>window.activation))
      }
      const samples=[]
      await card.waitFor()
      await frame()
      for(let i=0;i<5;i++){
        const detail=await measure(card,async()=>{await run.waitFor();await close.waitFor()})
        const log=await measure(run,async()=>{
          await latest.waitFor()
          await p.waitForFunction(()=>{
            const row=document.querySelector('[data-log-list] [data-seq="500"]')
            const box=row?.getBoundingClientRect()
            return box && box.y<innerHeight && box.bottom>0 && document.querySelector('.ant-drawer-title')?.getClientRects().length
          })
          assert.ok(await close.isEnabled())
        })
        assert.equal(await p.locator('[data-log-list] .logrow').count(),500)
        samples.push({detail,log})
        await close.click()
        await close.waitFor({state:'hidden'})
      }
      await card.click()
      await run.click()
      const filter=p.locator('[data-log-filter="worker-1"]')
      assert.equal(await filter.count(),1,'执行成员需要单独的筛选按钮')
      await filter.focus()
      await p.keyboard.press('Enter')
      assert.equal(await p.locator('[data-log-list] .logrow').count(),167)
      assert.equal(await p.locator('[data-log-list] [data-seq="499"]').count(),0)
      const target=p.locator('[data-log-list] [data-seq="245"]')
      await target.click()
      await p.locator('[data-log-reading]').waitFor()
      await p.locator('[data-log-back]').click()
      await p.waitForFunction(()=>document.activeElement.dataset.seq==='245')
      const prev=await p.locator('[data-log-list]').evaluate(el=>el.scrollTop)
      await p.locator('.ant-drawer .ant-segmented-item').first().click()
      await run.click()
      assert.equal(await filter.getAttribute('aria-pressed'),'true')
      assert.equal(await p.locator('[data-log-list]').evaluate(el=>el.scrollTop),prev)
      await p.screenshot({path:join(shots,'log-filter.png')})
      await filter.click()
      assert.equal(await p.locator('[data-log-list] .logrow').count(),500)
      await close.click()
      const median=key=>samples.map(s=>s[key]).sort((a,b)=>a-b)[2]
      const report={browser:browser.version(),viewport:'1440x1000',events:500,chars:600000,actors:3,samples,medianMs:{detail:median('detail'),log:median('log')}}
      writeFileSync(join(shots,'task-detail-benchmark.json'),JSON.stringify(report,null,2))
      console.log(JSON.stringify(report))
    })
  },
  async log(browser, dir) {
    const root = repo(dir, 'logs')
    await service(join(dir, 'data'), async ({ url, api }) => {
      const pid = (await api('register', { root })).id
      const t = await api('create', { pid, title: 'log0', goal: 'g' })
      for (let i = 1; i <= 520; i++) await api('rename', { id: t.id, title: 'log' + i })
      const p = await page(browser, url)
      await p.locator('.card', { hasText: 'log520' }).click()
      await p.locator('.ant-segmented-item', { hasText: '运行记录' }).click()
      const list = p.locator('[data-log-list]')
      await list.locator('.logrow').first().waitFor()
      assert.equal(await list.locator('.logrow').count(), 500, '最近 500 条')
      const atBottom = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 8)
      assert(await atBottom(), '默认跟随最新')
      // Open the oldest record in the window, then push it out with newer events.
      const oldest = list.locator('.logrow').first()
      const text = await oldest.locator('span').textContent()
      await oldest.click()
      await p.locator('[data-log-reading]').waitFor()
      for (let i = 521; i <= 540; i++) await api('rename', { id: t.id, title: 'log' + i })
      await p.locator('[data-log-old]').waitFor({ timeout: 15000 })
      assert.equal(await p.locator('[data-log-reading] pre').textContent(), text, '旧记录仍可阅读')
      await p.screenshot({ path: join(shots, 'log-old-window.png') })
      await p.locator('[data-log-old]').getByRole('button', { name: '跳到最新记录' }).click()
      await list.waitFor()
      await p.waitForFunction(() => {
        const el = document.querySelector('[data-log-list]')
        return el && el.scrollHeight - el.scrollTop - el.clientHeight < 8
      })
      assert.match(await list.locator('.logrow').last().textContent(), /更新名称/)
      await p.close()
    })
  },
  async messagesAuth(browser, dir) {
    const home = join(dir, 'user')
    mkdirSync(home)
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    process.env.HOME = process.env.USERPROFILE = home
    try {
      await service(join(dir, 'data'), async ({ url, api }) => {
        await api('register', { root: repo(dir, 'auth') })
        const context = await browser.newContext()
        await context.addInitScript(() => localStorage.setItem('adoing.language', 'zh'))
        const p = await context.newPage()
        p.setDefaultTimeout(8000)
        await p.goto(url)
        const guide = p.locator('.ant-modal', { hasText: '开始使用 ADoing' })
        await guide.locator('[data-onboarding-panels]').getByText('连接模型').click()
        await guide.locator('[data-onboarding-model] .ant-select').first().click()
        await p.locator('.ant-select-item-option', { hasText: 'Anthropic Messages' }).click()
        const check = p.getByRole('checkbox', { name: /Bearer/ })
        assert.equal(await check.isChecked(), false)
        await check.check()
        const base = guide.locator('[data-onboarding-base]')
        assert.equal(await base.getAttribute('placeholder'), 'https://api.anthropic.com/v1')
        await base.fill('http://127.0.0.1:9/relay/v1/messages')
        await guide.locator('[data-onboarding-model-id]').fill('synthetic')
        await guide.locator('[data-onboarding-save]').click()
        await guide.locator('[data-onboarding-skills]').waitFor()
        const [profile] = (await api('state')).profiles
        assert.equal(profile.anthropicBearer, true)
        assert.equal(profile.base, 'http://127.0.0.1:9/relay/v1')
        await guide.locator('[data-onboarding-later]').click()
        await guide.waitFor({ state: 'hidden' })
        await p.locator('button.nav', { hasText: '模型与角色' }).click()
        await p.locator('article', { hasText: 'synthetic' }).getByRole('button', { name: /编\s*辑/ }).click()
        assert.equal(await check.isChecked(), true)
        await p.screenshot({ path: join(shots, 'messages-auth.png') })
        await check.uncheck()
        await p.getByRole('button', { name: '保存配置' }).click()
        await check.waitFor({ state: 'hidden' })
        assert.equal((await api('state')).profiles[0].anthropicBearer, false)
        await context.close()
      })
    } finally {
      Object.assign(process.env, saved)
    }
  },
  async onboarding(browser, dir) {
    const root = repo(dir, 'first')
    // A global Skill to discover under an isolated home folder.
    const home = join(dir, 'user')
    mkdirSync(join(home, '.agents', 'skills', 'writer'), { recursive: true })
    writeFileSync(join(home, '.agents', 'skills', 'writer', 'SKILL.md'), '# writer - Write clearly.')
    const reply = JSON.stringify({ choices: [{ message: { content: 'OK' } }] })
    const { createServer } = await import('node:http')
    let fetched=0
    const mock = createServer((q, r) => {
      if(q.url==='/v1/models'){
        fetched++
        q.resume()
        r.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({data:[{id:'mock-model'},{id:'other'}]}))
        return
      }
      q.resume()
      q.on('end', () => r.writeHead(200, { 'Content-Type': 'application/json' }).end(reply))
    })
    await new Promise((ok) => mock.listen(0, '127.0.0.1', ok))
    const base = `http://127.0.0.1:${mock.address().port}/v1`
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
    process.env.HOME = process.env.USERPROFILE = home
    try {
      await service(join(dir, 'data'), async ({ url, api }) => {
        await api('register', { root })
        const context = await browser.newContext()
        await context.addInitScript(() => localStorage.setItem('adoing.language', 'zh'))
        const p = await context.newPage()
        await p.goto(url)
        const guide = p.locator('.ant-modal', { hasText: '开始使用 ADoing' })
        await guide.waitFor()
        const discovery=guide.locator('[data-onboarding-skills]')
        await discovery.getByText('writer',{exact:true}).click()
        const search=discovery.getByPlaceholder('搜索名称或来源路径')
        await search.fill('no match')
        assert.equal(await discovery.getByText('writer',{exact:true}).count(),0)
        await search.fill('.agents')
        assert.ok(await discovery.locator('input[type=checkbox]').isChecked())
        await discovery.getByText('重新扫描').click()
        await discovery.getByText('writer',{exact:true}).waitFor()
        assert.ok(await discovery.locator('input[type=checkbox]').isChecked())
        await guide.getByRole('button', { name: '加载所选' }).click()
        await p.locator('.ant-message-notice', { hasText: '已加载' }).waitFor()
        assert.equal((await api('state')).skills.length, 1)
        await guide.locator('[data-onboarding-panels]').getByText('连接模型').click()
        await guide.locator('[data-onboarding-base]').fill(base)
        const picker=guide.locator('[data-onboarding-model-id]')
        await picker.fill('MOCK')
        assert.equal(fetched,0)
        await guide.locator('[data-onboarding-models]').click()
        await p.locator('.ant-select-item-option-content',{hasText:'mock-model'}).waitFor({timeout:6500})
        await picker.press('Escape')
        await p.locator('.ant-select-dropdown:visible').waitFor({state:'hidden'})
        assert.equal(await picker.inputValue(),'MOCK')
        await picker.click()
        await picker.press('ArrowDown')
        await picker.press('Enter')
        assert.equal(await picker.inputValue(),'mock-model')
        assert.equal(fetched,1)
        // Switching panels keeps the draft; testing saves nothing.
        await guide.locator('[data-onboarding-panels]').getByText('全局 Skills').click()
        await guide.locator('[data-onboarding-panels]').getByText('连接模型').click()
        assert.equal(await guide.locator('[data-onboarding-model-id]').inputValue(), 'mock-model')
        await guide.getByRole('button', { name: '测试连接' }).click()
        await guide.locator('.ant-alert-success').waitFor()
        assert.equal((await api('state')).profiles.length, 0, '测试不保存')
        await guide.locator('[data-onboarding-save]').click()
        await guide.locator('[data-onboarding-skills]').waitFor()
        const s = await api('state')
        assert.equal(s.profiles.length, 1)
        assert.deepEqual(Object.values(s.roles), Array(4).fill(s.profiles[0].id), '默认分配给所有角色')
        await guide.locator('[data-onboarding-later]').click()
        await p.reload()
        await p.locator('aside').waitFor()
        await delay(1200)
        assert.equal(await guide.count(), 0, '完成或跳过后不再弹出')
        await context.close()
      })
    } finally {
      Object.assign(process.env, saved)
      mock.close()
    }
  },
  async context(browser, dir) {
    const root = repo(dir, 'ctx')
    await service(join(dir, 'data'), async ({ url, api }) => {
      await api('register', { root })
      const c = await api('profile', { name: 'gpt', kind: 'chat', model: 'gpt-4o', base: 'http://127.0.0.1:9/v1', key: 'k' })
      const p = await page(browser, url)
      await p.locator('button.nav', { hasText: '模型与角色' }).click()
      const info = p.locator('article', { hasText: 'gpt' }).locator('[data-window-info]')
      assert.match(await info.textContent(), /128K · 模型目录/)
      await p.locator('[data-context-edit]').click()
      const form = p.locator('[data-context-form]')
      await form.locator('[data-window-select]').click()
      await p.locator('.ant-select-item-option', { hasText: '512K' }).click()
      await form.locator('.ant-select').nth(1).click()
      await p.locator('.ant-select-item-option', { hasText: '自定义' }).last().click()
      await form.locator('[data-ratio-custom] input, input[data-ratio-custom]').first().fill('85')
      assert.match(await form.textContent(), /435,200 tokens/)
      await form.locator('[data-context-save]').click()
      await p.locator('.ant-message-notice', { hasText: '已保存上下文设置' }).waitFor()
      const s = await api('state')
      assert.deepEqual([s.context.window, s.context.ratio, s.context.compress], [512000, 85, true])
      // A connection-specific window replaces the catalog value.
      await p.locator('article', { hasText: 'gpt' }).getByRole('button', { name: /^编\s?辑$/ }).click()
      await p.locator('[data-window-select]').first().click()
      await p.locator('.ant-select-item-option', { hasText: '自定义' }).last().click()
      await p.locator('[data-window-custom] input, input[data-window-custom]').first().fill('64000')
      await p.getByRole('button', { name: '保存配置' }).click()
      await p.locator('article', { hasText: 'gpt' }).locator('[data-window-info]', { hasText: '64K · 单独指定' }).waitFor()
      await p.reload()
      await p.locator('button.nav', { hasText: '模型与角色' }).click()
      await p.locator('[data-window-info]', { hasText: '64K · 单独指定' }).waitFor()
      assert.equal((await api('state')).profiles[0].window, 64000)
      assert.equal(c.id, (await api('state')).profiles[0].id)
      await p.close()
    })
  },
  async english(browser, dir) {
    const root = repo(dir, 'english')
    await service(join(dir, 'data'), async ({ url, api }) => {
      await api('register', { root })
      const c = await api('profile', { name: 'conn', kind: 'chat', model: 'm', base: 'http://127.0.0.1:9/v1', key: 'k' })
      const p = await page(browser, url, undefined, 'en')
      await p.locator('button.nav', { hasText: NAV_MODELS }).click()
      await p.locator('article', { hasText: 'conn' }).getByRole('button', { name: EDIT }).click()
      // Another client saves first; this stale save fails with an English service error.
      await api('profile', { profileId: c.id, version: c.version, name: 'conn', kind: 'chat', model: 'm2', base: 'http://127.0.0.1:9/v1' })
      await p.getByRole('button', { name: SAVE }).click()
      const note = p.locator('.ant-message-notice').last()
      await note.waitFor()
      const text = await note.textContent()
      assert.match(text, /changed in another window/, text)
      assert.doesNotMatch(text, /[一-鿿]/, '英文界面不显示中文后端错误')
      await p.close()
    })
  },
  async files(browser, dir) {
    const root = repo(dir, 'files')
    mkdirSync(join(root, 'build'))
    writeFileSync(join(root, 'build', 'kept.txt'), 'tracked')
    execFileSync('git', ['add', '-f', 'build/kept.txt'], { cwd: root })
    execFileSync('git', ['-c', 'user.email=l@example.invalid', '-c', 'user.name=L', 'commit', '-qm', 'kept'], { cwd: root })
    writeFileSync(join(root, '.gitignore'), 'build/\n')
    writeFileSync(join(root, 'build', 'hidden.txt'), 'ignored')
    await service(join(dir, 'data'), async ({ url, api }) => {
      await api('register', { root })
      const p = await page(browser, url)
      await p.locator('button.nav', { hasText: '项目文件' }).click()
      const folder = p.locator('[data-ignored]', { hasText: 'build' })
      await folder.waitFor()
      assert.match(await folder.getAttribute('aria-label'), /Git 忽略的目录/)
      assert.equal(await folder.evaluate((el) => getComputedStyle(el).color), 'rgb(153, 153, 153)')
      await folder.click()
      await p.locator('.ant-tree-title', { hasText: 'kept.txt' }).waitFor()
      assert.equal(await p.locator('.ant-tree-title', { hasText: 'hidden.txt' }).count(), 0, '忽略的未跟踪文件不出现')
      await p.screenshot({ path: join(shots, 'files-ignored.png') })
      await p.close()
    })
  },
  async usage(browser, dir) {
    const root = repo(dir, 'usage')
    const { createServer } = await import('node:http')
    const answers = [
      { choices: [{ message: { content: 'plan a' } }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } } },
      { choices: [{ message: { content: 'plan b' } }], usage: { input_tokens: 25, output_tokens: 5 } },
    ]
    const mock = createServer((q, r) => {
      q.resume()
      q.on('end', () => r.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answers.shift())))
    })
    await new Promise((ok) => mock.listen(0, '127.0.0.1', ok))
    const base = `http://127.0.0.1:${mock.address().port}/v1`
    try {
      await service(join(dir, 'data'), async ({ url, api }) => {
        const pid = (await api('register', { root })).id
        const a = await api('profile', { name: 'A', kind: 'chat', model: 'model-a', base, key: 'k' })
        const b = await api('profile', { name: 'B', kind: 'chat', model: 'model-b', base, key: 'k' })
        const run = async (profile, title) => {
          const s = await api('state')
          await api('roles', { plan: profile.id, rolesVersion: s.rolesVersion })
          const t = await api('create', { pid, title, goal: 'g' })
          await api('plan', { id: t.id })
          for (let i = 0; i < 100 && (await api('state')).tasks.find((x) => x.id === t.id).busy; i++) await delay(100)
        }
        await run(a, 'task-a')
        await run(b, 'task-b')
        const s = await api('state')
        await api('roles', { plan: a.id, rolesVersion: s.rolesVersion })
        await api('removeProfile', { id: b.id, confirm: b.id, version: b.version })
        const p = await page(browser, url)
        await p.getByRole('button', { name: '项目设置' }).click()
        await p.locator('[data-usage] summary').waitFor()
        const rows = p.locator('[data-usage-row]')
        await rows.first().waitFor()
        assert.equal(await rows.count(), 2)
        assert.equal(await rows.nth(0).getAttribute('data-usage-row'), 'model-a', '按总 Token 降序')
        assert.equal(await rows.nth(0).locator('[data-usage-share]').textContent(), '80.0%')
        assert.equal(await rows.nth(1).locator('[data-usage-share]').textContent(), '20.0%')
        assert.match(await rows.nth(1).textContent(), /仅有历史记录/)
        assert.equal(await p.locator('[data-usage-cache]').textContent(), '40.0%')
        assert.match(await rows.nth(1).textContent(), /缓存命中率 —/, '未知命中率显示 —')
        await rows.nth(0).locator('button').click()
        await rows.nth(0).locator('[data-usage-detail]', { hasText: 'task-a' }).waitFor()
        await rows.nth(1).locator('button').click()
        assert.equal(await p.locator('[data-usage-detail]').count(), 1, '每次最多展开一个模型')
        await p.screenshot({ path: join(shots, 'usage.png') })
        const old=s.tasks.find(t=>t.title==='task-b')
        const removed=await api('trash',{pid,id:old.id,life:old.life??0,request:'usage-recycle'})
        assert.ok(removed.deleted)
        await p.reload()
        await p.locator('[data-preferences]').click()
        await rows.nth(1).waitFor({timeout:7000})
        assert.equal(await rows.nth(1).locator('[data-usage-share]').textContent(),'20.0%')
        await api('purge',{pid,id:old.id,updated:removed.updated,confirm:old.id})
        await p.reload()
        await p.locator('[data-preferences]').click()
        await rows.first().waitFor()
        assert.equal(await rows.count(),1)
        assert.equal(await rows.first().locator('[data-usage-share]').textContent(),'100.0%')
        await p.close()
      })
    } finally {
      mock.close()
    }
  },
}

const browser = await chromium.launch(process.platform==='linux'
  ? {executablePath:'/usr/bin/chromium',chromiumSandbox:true,headless:true}
  : {channel:process.platform==='darwin'?'chrome':'msedge',headless:true})
const results = {}
try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (wanted.length && !wanted.includes(name)) continue
    const dir = mkdtempSync(join(tmpdir(), `adoing-${name}-`))
    try {
      await fn(browser, dir)
      results[name] = 'pass'
    } catch (e) {
      results[name] = 'FAIL: ' + (e.stack || e).toString().split('\n').slice(0, 16).join(' | ')
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify({ binary, results }, null, 2))
if (Object.values(results).some((r) => r !== 'pass')) process.exit(1)
