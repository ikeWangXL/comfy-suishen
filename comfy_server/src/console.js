
const $=(selector,root=document)=>root.querySelector(selector);
const $$=(selector,root=document)=>Array.from(root.querySelectorAll(selector));
const API='/api/v1';
const TOKEN_KEY='comfy_console_token';
let token=sessionStorage.getItem(TOKEN_KEY)||'';
let toastTimer=null;
let currentView='overview';
let currentDirectory='';
let drives=[];
let inspection=null;
let backups=[];
let refreshTimer=0;
const loginCodeDialog=$('#loginCodeDialog');
let loginCodeTimer;
let loginCodeRequest=0;
async function refreshLoginCode() {
  const request=++loginCodeRequest;
  const button=$('#refreshLoginCode');
  const image=$('#loginCodeImage');
  const hint=$('#loginCodeHint');
  clearTimeout(loginCodeTimer);
  image.hidden=true;
  hint.textContent='正在生成…';
  button.disabled=true;
  try {
    const result=await api('/local/api/login-code',{method:'POST',body:JSON.stringify({address:loginCodeDialog.dataset.address})});
    if(request!==loginCodeRequest) return;
    image.src=result.image;
    image.hidden=false;
    hint.textContent=(loginCodeDialog.dataset.address==='p2p'?'手机可直接使用流量扫码。':'在 App 中点「扫码登录」。')+'登录码两分钟内有效，仅可使用一次。';
    loginCodeTimer=setTimeout(()=>{
      image.hidden=true;
      hint.textContent='登录码已过期，请重新生成。';
    },Math.max(0,result.expiresAt-Date.now()));
  } catch(error) {
    if(request===loginCodeRequest) hint.textContent=error.message;
  } finally {
    if(request===loginCodeRequest) button.disabled=false;
  }
}
$('#refreshLoginCode').addEventListener('click',refreshLoginCode);
$('#closeLoginCode').addEventListener('click',()=>loginCodeDialog.close());
loginCodeDialog.addEventListener('close',()=>{
  ++loginCodeRequest;
  clearTimeout(loginCodeTimer);
  $('#loginCodeImage').removeAttribute('src');
});
const viewNames={overview:['运行概览','Server、ComfyUI 与图库当前状态'],services:['服务与连接','ComfyUI、AI、账号与启动方式'],content:['图库与档案','存储位置、空间与工作流配置档'],diagnostics:['备份与诊断','本机备份、恢复与脱敏日志']};
function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('on');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('on'),2800);}
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));}
function bytes(value){const n=Number(value);if(!Number.isFinite(n)||n<0)return'—';if(n>=1e9)return(n/1e9).toFixed(1)+' GB';if(n>=1e6)return Math.round(n/1e6)+' MB';return Math.round(n/1e3)+' KB';}
function localDate(value){if(!value)return'—';const date=new Date(value);return Number.isNaN(date.getTime())?String(value):date.toLocaleString(undefined,{hour12:false});}
function setMessage(id,message,isError=false){const el=$(id);if(!el)return;el.textContent=message;el.classList.toggle('error',isError);}
async function api(path,options={}){
  const headers={Accept:'application/json',...(options.headers||{})};
  if(options.body!==undefined)headers['content-type']='application/json';
  if(token)headers.Authorization='Bearer '+token;
  const response=await fetch(path,{...options,headers});
  let body={};try{body=await response.json();}catch{}
  if(!response.ok){const error=body.error||{};if(response.status===401&&error.code==='AUTH_REQUIRED'&&token){sessionStorage.removeItem(TOKEN_KEY);token='';showLogin('登录已失效，请重新登录。');}throw new Error(error.message||'请求失败（HTTP '+response.status+'）');}
  return body.data??body;
}
function showLogin(message=''){
  if(loginCodeDialog.open) loginCodeDialog.close();
  let layer=$('#loginLayer');
  if(!layer){layer=document.createElement('div');layer.id='loginLayer';layer.className='login-layer';layer.innerHTML='<form class="login-card" id="loginForm"><div class="brand-mark">C</div><div class="eyebrow">COMFY / SERVER</div><h1>电脑服务控制台</h1><p class="hint">仅本机访问 · 使用 App 共用的 owner 账号</p><label class="field"><span>用户名</span><input id="loginName" autocomplete="username" value="admin" required></label><label class="field"><span>密码</span><input id="loginPassword" type="password" autocomplete="current-password" required></label><div class="alert error" id="loginMessage" hidden></div><button class="btn primary" type="submit">登录</button><p class="hint">首次使用默认账号 admin / admin</p></form>';document.body.append(layer);$('#loginForm').addEventListener('submit',login);}
  layer.hidden=false;const msg=$('#loginMessage');msg.textContent=message;msg.hidden=!message;$('#loginPassword').value='';$('#loginName').focus();
}
function hideLogin(){$('#loginLayer').hidden=true;}
async function login(event){event.preventDefault();const button=$('#loginForm button[type=submit]');button.disabled=true;button.textContent='正在登录…';try{const result=await api('/api/v1/auth/login',{method:'POST',body:JSON.stringify({username:$('#loginName').value.trim(),password:$('#loginPassword').value})});token=result.accessToken;sessionStorage.setItem(TOKEN_KEY,token);$('#ownerName').textContent=result.account.username+' · 已登录';hideLogin();await refreshAll();}catch(error){const msg=$('#loginMessage');msg.textContent=error.message;msg.hidden=false;}finally{button.disabled=false;button.textContent='登录';}}
async function logout(){try{await api(API+'/auth/logout',{method:'POST',body:'{}'});}catch{}sessionStorage.removeItem(TOKEN_KEY);token='';showLogin('已退出本机控制台。');}
$$('.nav-btn').forEach(btn=>btn.addEventListener('click',()=>{currentView=btn.dataset.view;$$('.nav-btn').forEach(item=>item.classList.toggle('on',item===btn));$$('[data-panel]').forEach(panel=>panel.hidden=panel.dataset.panel!==currentView);$('#viewTitle').textContent=viewNames[currentView][0];$('#viewSub').textContent=viewNames[currentView][1];if(currentView==='content')refreshContent();if(currentView==='diagnostics')refreshDiagnostics();}));
$('#logoutBtn').addEventListener('click',logout);
async function copyAddress(address){try{await navigator.clipboard.writeText(address);toast('局域网地址已复制');}catch{toast('请手动复制地址：'+address);}}
function renderOverview(status,service,config,workflows){
  const storage=status.storage||{};const comfy=status.comfy||{};const queue=status.queue||{};const defaultName=(workflows.items||[]).find(item=>item.isDefault)?.name||'未设置';
  const lane=(service.lan?.addresses||[]).map(address=>'<div class="row"><div class="row-copy"><span class="row-label">'+escapeHtml(address)+'</span><span class="row-desc">同一局域网内可用浏览器访问</span></div><a class="btn" target="_blank" rel="noopener" href="'+escapeHtml(address)+'">打开 Web</a><button class="btn" data-copy="'+escapeHtml(address)+'">复制地址</button><button class="btn primary" data-login-code="'+escapeHtml(address)+'">生成登录码</button></div>').join('')||'<p class="hint">未发现局域网地址。</p>';
  $('#overviewPanel').innerHTML='<div class="card-grid">'+
    '<article class="card"><div class="card-head"><h2>电脑服务</h2><span>'+escapeHtml(service.server?.version||'')+' · API '+escapeHtml(service.server?.apiVersion||'')+'</span></div><div class="status-line">运行正常</div><div class="metric-sub">API 端口 '+escapeHtml(service.lan?.apiPort??'—')+' · 已运行 '+escapeHtml(Math.floor((service.server?.uptimeSeconds||0)/3600)+' 小时')+'</div></article>'+
    '<article class="card"><div class="card-head"><h2>ComfyUI</h2><span>最近检查 '+escapeHtml(localDate(comfy.lastCheckedAt))+'</span></div><div class="status-line '+(comfy.connected?'':'error')+'">'+(comfy.connected?'已连接':'未连接')+'</div><div class="metric-sub">'+escapeHtml(comfy.baseUrl||'—')+' · '+escapeHtml(comfy.version||'版本未知')+'</div></article>'+
    '<article class="card"><div class="card-head"><h2>图库空间</h2><span>'+(storage.writable?'可写':'不可写')+'</span></div><div class="metric"><b>'+escapeHtml(bytes(storage.freeBytes))+'</b><span>可用</span></div><div class="meter"><span style="width:'+escapeHtml(storage.totalBytes?Math.min(100,Math.max(0,100*storage.freeBytes/storage.totalBytes)):0)+'%"></span></div><div class="metric-sub">'+escapeHtml(storage.rootDisplay||'未配置图库目录')+' · 共 '+escapeHtml(bytes(storage.totalBytes))+'</div></article>'+
    '<article class="card"><div class="card-head"><h2>工作流配置档</h2><span>'+escapeHtml(workflows.items?.length||0)+' 个档案</span></div><div class="metric"><b>'+escapeHtml(defaultName)+'</b><span>默认</span></div><div class="metric-sub">'+escapeHtml((workflows.items||[]).filter(item=>(item.supportedModes||[]).length>0).length)+' 个可生成 · '+escapeHtml((workflows.items||[]).filter(item=>(item.supportedModes||[]).length===0).length)+' 个不可生成档案</div></article>'+
    '<article class="card wide"><div class="card-head"><h2>手机连接地址</h2></div>'+lane+
    '<div class="row"><div class="row-copy"><span class="row-label">鸿蒙 App 外网直连 · 实验</span><span class="row-desc">使用公共信令协商直连，无需同一 Wi-Fi。部分网络会阻止直连。</span></div>'+
    (service.lan?.p2pEnabled?'<button class="btn" id="stopP2p">关闭外网直连</button>':'')+'<button class="btn primary" data-login-code="p2p">外网扫码</button></div></article>'+
    '<article class="card"><div class="card-head"><h2>当前用户登录自启</h2><span>autoStart</span></div><div class="row"><div class="row-copy"><span class="row-label">Windows 登录后启动服务</span><span class="row-desc">不修改 ComfyUI 自身的启动方式</span></div><label class="switch"><input type="checkbox" data-action="autostart" aria-label="Windows 登录后启动服务"><span class="track"><span class="knob"></span></span></label></div></article>'+
    '<article class="card"><div class="card-head"><h2>当前队列</h2><span>状态快照</span></div><div class="metric"><b>'+escapeHtml(queue.runningJobId?'有任务运行':'空闲')+'</b><span>'+escapeHtml(queue.pendingJobs||0)+' 等待</span></div><div class="metric-sub">App 断线不会取消任务，重连后从 REST 恢复状态。</div></article></div>';
  $$('[data-copy]').forEach(btn=>btn.addEventListener('click',()=>copyAddress(btn.dataset.copy)));
  $('#stopP2p')?.addEventListener('click',async()=>{try{await api('/local/api/p2p/off',{method:'POST'});await refreshAll();}catch(error){toast(error.message);}});
  $$('[data-login-code]').forEach(btn=>btn.addEventListener('click',()=>{
    loginCodeDialog.dataset.address=btn.dataset.loginCode;
    loginCodeDialog.showModal();
    refreshLoginCode();
  }));
  $$('[data-action="autostart"]').forEach(input=>{input.checked=Boolean(config.autoStart);input.addEventListener('change',async()=>{input.disabled=true;try{const result=await api('/local/api/service/autostart',{method:'PUT',body:JSON.stringify({enabled:input.checked})});$$('[data-action="autostart"]').forEach(other=>other.checked=result.enabled);toast(result.enabled?'已开启当前用户登录自启':'已关闭登录自启');}catch(error){input.checked=!input.checked;toast(error.message);}finally{input.disabled=false;}});});
}
function renderServices(service,config,ai,account){
  $('#servicesPanel').innerHTML='<div class="card-grid">'+
    '<article class="card wide"><div class="card-head"><h2>ComfyUI 连接</h2><span>仅电脑控制台可修改</span></div><div class="form-grid"><div class="field"><label for="comfyUrl">Base URL</label><input id="comfyUrl" value="'+escapeHtml(config.comfyBaseUrl||'')+'" spellcheck="false"></div></div><div class="row"><div class="row-copy"><span id="comfyTestState" class="status-line '+(service.comfy?.connected?'':'error')+'">'+(service.comfy?.connected?'连接正常':'尚未验证')+'</span><span class="row-desc" id="comfyTestDetail">'+escapeHtml(service.comfy?.version||'测试连接会显示结果与耗时')+'</span></div></div><div class="actions"><button class="btn primary" id="testComfy">测试连接</button><button class="btn" id="saveComfy">保存配置</button></div></article>'+
    '<article class="card"><div class="card-head"><h2>Server 监听</h2><span>网络边界</span></div><div class="row"><div class="row-copy"><span class="row-label">App API</span></div><span class="row-value">0.0.0.0:'+escapeHtml(service.lan?.apiPort??'8788')+'</span></div><div class="row"><div class="row-copy"><span class="row-label">本机控制台</span></div><span class="row-value">127.0.0.1:'+escapeHtml(service.lan?.consolePort??'8787')+'</span></div><p class="hint">控制台不会成为 LAN 管理入口；ComfyUI 端口不直接提供给手机。</p></article>'+
    '<article class="card"><div class="card-head"><h2>服务启动</h2><span>autoStart</span></div><div class="row"><div class="row-copy"><span class="row-label">当前用户登录自启</span><span class="row-desc">使用 Windows 当前用户配置</span></div><label class="switch"><input type="checkbox" id="autoStartSetting" aria-label="当前用户登录自启"><span class="track"><span class="knob"></span></span></label></div></article>'+
    '<article class="card wide"><div class="card-head"><h2>自定义 LLM</h2><span>密钥只写入、不回显</span></div><div class="row"><div class="row-copy"><span class="row-label">启用自定义扩写</span></div><label class="switch"><input type="checkbox" id="aiEnabled" aria-label="启用自定义扩写"><span class="track"><span class="knob"></span></span></label></div><div class="form-grid"><div class="field"><label for="aiEndpoint">Endpoint</label><input id="aiEndpoint" value="'+escapeHtml(ai.endpoint||'')+'" spellcheck="false"></div><div class="field"><label for="aiModel">Model</label><input id="aiModel" value="'+escapeHtml(ai.model||'')+'" spellcheck="false"></div></div><div class="field"><label for="aiKey">API Key</label><input id="aiKey" type="password" placeholder="'+(ai.hasApiKey?'已保存；输入以替换':'未设置')+'" autocomplete="new-password"></div><div class="actions"><button class="btn primary" id="saveAi">保存配置</button><button class="btn danger" id="clearAiKey">清除密钥</button></div></article>'+
    '<article class="card wide"><div class="card-head"><h2>Owner 账号</h2><span>App 与控制台共用</span></div><div class="form-grid"><div class="field"><label for="accountName">用户名</label><input id="accountName" value="'+escapeHtml(account.username||'')+'" autocomplete="username"></div><div class="field"><label for="currentPassword">当前密码</label><input id="currentPassword" type="password" autocomplete="current-password"></div></div><div class="field"><label for="newPassword">新密码</label><input id="newPassword" type="password" autocomplete="new-password" placeholder="留空则只修改用户名"></div><p class="hint">修改成功后所有旧会话会被撤销，需要使用新凭据重新登录。</p><div class="actions"><button class="btn primary" id="saveAccount">保存账号</button></div></article></div>';
  $('#autoStartSetting').checked=Boolean(config.autoStart);
  $('#testComfy').addEventListener('click',testComfy);
  $('#saveComfy').addEventListener('click',saveComfy);
  $('#autoStartSetting').addEventListener('change',async event=>{const control=event.currentTarget;control.disabled=true;try{const result=await api('/local/api/service/autostart',{method:'PUT',body:JSON.stringify({enabled:control.checked})});control.checked=result.enabled;toast(result.enabled?'已开启当前用户登录自启':'已关闭登录自启');}catch(error){control.checked=!control.checked;toast(error.message);}finally{control.disabled=false;}});
  $('#saveAi').addEventListener('click',saveAi);
  $('#clearAiKey').addEventListener('click',clearAiKey);
  $('#saveAccount').addEventListener('click',saveAccount);
}
async function testComfy(){const button=$('#testComfy');button.disabled=true;button.textContent='正在测试…';try{const result=await api('/local/api/config/comfy/test',{method:'POST',body:JSON.stringify({comfyBaseUrl:$('#comfyUrl').value.trim()})});$('#comfyTestState').textContent=result.connected?'连接正常':'连接失败';$('#comfyTestState').classList.toggle('error',!result.connected);$('#comfyTestDetail').textContent=result.message+' · '+result.elapsedMs+' ms';toast(result.message);}catch(error){toast(error.message);}finally{button.disabled=false;button.textContent='测试连接';}}
async function saveComfy(){try{await api('/local/api/config/comfy',{method:'PUT',body:JSON.stringify({comfyBaseUrl:$('#comfyUrl').value.trim()})});toast('ComfyUI 地址已保存');await refreshAll();}catch(error){toast(error.message);}}
async function saveAi(){const body={enabled:$('#aiEnabled').checked,endpoint:$('#aiEndpoint').value.trim(),model:$('#aiModel').value.trim()};const key=$('#aiKey').value;if(key)body.apiKey=key;try{await api(API+'/ai/settings',{method:'PUT',body:JSON.stringify(body)});$('#aiKey').value='';toast('自定义 LLM 配置已保存');await refreshAll();}catch(error){toast(error.message);}}
async function clearAiKey(){if(!confirm('清除已保存的自定义 LLM 密钥？'))return;try{await api(API+'/ai/settings',{method:'PUT',body:JSON.stringify({clearApiKey:true})});toast('自定义 LLM 密钥已清除');await refreshAll();}catch(error){toast(error.message);}}
async function saveAccount(){const username=$('#accountName').value.trim();const currentPassword=$('#currentPassword').value;const newPassword=$('#newPassword').value;const body={currentPassword};if(username)body.newUsername=username;if(newPassword)body.newPassword=newPassword;if(!body.newUsername&&!body.newPassword){toast('请修改用户名或输入新密码');return;}if(!confirm('保存后所有现有登录会话都会失效，需要重新登录。继续吗？'))return;try{await api(API+'/auth/account',{method:'PUT',body:JSON.stringify(body)});sessionStorage.removeItem(TOKEN_KEY);token='';showLogin('账号已更新，请使用新凭据登录。');}catch(error){toast(error.message);}}
function renderContent(storage,workflows){const items=workflows.items||[];$('#contentPanel').innerHTML='<div class="card-grid">'+
  '<article class="card wide"><div class="card-head"><h2>图库根目录</h2><span class="status-line '+(storage.writable?'':'warn')+'">'+(storage.configured?(storage.writable?'可写 · 已验证':'不可写'):'未配置')+'</span></div><div class="row"><div class="row-copy"><span class="row-label">'+escapeHtml(storage.rootDisplay||'尚未选择图库目录')+'</span><span class="row-desc">仅索引 App 任务成功生成并入库的图片，不扫描既有 output。</span></div><button class="btn" id="chooseDirectory">'+(storage.configured?'更改目录':'选择目录')+'</button></div><div class="metric"><b>'+escapeHtml(bytes(storage.freeBytes))+'</b><span>剩余 / '+escapeHtml(bytes(storage.totalBytes))+'</span></div><div class="meter"><span style="width:'+escapeHtml(storage.totalBytes?Math.min(100,Math.max(0,100*storage.freeBytes/storage.totalBytes)):0)+'%"></span></div></article>'+
  '<article class="card wide"><div class="card-head"><h2>工作流配置档</h2><span>'+items.length+' 个档案</span></div><div class="workflow-list">'+(items.length?items.map(profile=>{const count=profile.capabilitySummary?.parameterCount||0;const modes=(profile.supportedModes||[]).map(mode=>mode==='quick'?'普通':'专业').join(' / ')||'不可生成';const migrated=count===0;return '<div class="workflow-row"><div class="workflow-copy"><b>'+escapeHtml(profile.name)+(profile.isDefault?' · 默认':'')+'</b><span>'+(migrated?'V1 迁移或无参数档案 · 重新上传 V1.1 模板以启用生成':('更新 '+escapeHtml(localDate(profile.updatedAt))+' · '+escapeHtml(modes)+' · '+escapeHtml(profile.fingerprint||'')))+'</span></div>'+(profile.isDefault?'':'<button class="btn" data-workflow-action="default" data-id="'+escapeHtml(profile.workflowId)+'">设默认</button>')+'<button class="btn" data-workflow-action="rename" data-id="'+escapeHtml(profile.workflowId)+'">重命名</button><button class="btn danger" data-workflow-action="delete" data-id="'+escapeHtml(profile.workflowId)+'">删除</button></div>';}).join(''):'<p class="hint">暂无工作流配置档。上传 V1.1 API JSON 后，Server 会检查参数与依赖。</p>')+'</div><div class="actions"><button class="btn primary" id="uploadWorkflow">上传 API JSON</button></div><p class="hint">上传后由 Server 自动检查参数、LoRA、扩写能力与支持模式；原始 JSON 不在控制台编辑。</p></article></div>';
  $('#chooseDirectory').addEventListener('click',openDirectory);
  $('#uploadWorkflow').addEventListener('click',()=>$('#workflowFile').click());
  $$('[data-workflow-action]').forEach(button=>button.addEventListener('click',()=>workflowAction(button.dataset.id,button.dataset.workflowAction)));
}
async function refreshContent(){try{const [storage,workflows]=await Promise.all([api(API+'/storage'),api(API+'/workflows')]);renderContent(storage,workflows);}catch(error){toast(error.message);}}
async function workflowAction(id,action){try{if(action==='default'){await api(API+'/workflows/default',{method:'PUT',body:JSON.stringify({workflowId:id})});toast('默认工作流已更新');}else if(action==='rename'){const profile=(await api(API+'/workflows')).items.find(item=>item.workflowId===id);const name=prompt('输入新的档案名称',profile?.name||'');if(name===null)return;await api(API+'/workflows/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({name})});toast('档案已重命名');}else{if(!confirm('删除此工作流档案及电脑上的 JSON？已有图片和任务记录会保留。'))return;await api(API+'/workflows/'+encodeURIComponent(id),{method:'DELETE'});toast('工作流档案已删除');}await refreshAll();}catch(error){toast(error.message);}}
function openInspection(result,fileName){inspection={...result,fileName};let sheet=$('#inspectSheet');if(!sheet){sheet=document.createElement('section');sheet.id='inspectSheet';sheet.className='sheet inspect-sheet';sheet.setAttribute('role','dialog');sheet.setAttribute('aria-modal','true');sheet.innerHTML='<div class="sheet-head"><h2>工作流检查结果</h2><button class="icon-btn" id="closeInspect" aria-label="关闭">✕</button></div><div class="sheet-body" id="inspectBody"></div><div class="sheet-foot"><button class="btn" id="cancelInspect">取消</button><button class="btn primary" id="saveProfile">保存档案</button></div>';$('.main').append(sheet);$('#closeInspect').addEventListener('click',closeInspection);$('#cancelInspect').addEventListener('click',closeInspection);$('#saveProfile').addEventListener('click',saveProfile);}
  const modes=(result.suggestedModes||[]);const issues=result.issues||[];const params=result.parameters||[];const loras=result.loras||[];
  $('#inspectBody').innerHTML='<label class="field"><span>档案名称</span><input id="profileName" maxlength="40" value="'+escapeHtml(fileName.replace(/\.json$/i,''))+'"></label><p class="hint">'+(issues.length?'检查发现 '+issues.length+' 项问题':'检查通过')+' · '+params.length+' 个参数 · '+loras.length+' 个 LoRA</p><div class="field"><span>确认支持模式</span>'+['quick','professional'].map(mode=>'<label class="mode-choice"><input type="checkbox" name="confirmedMode" value="'+mode+'" '+(modes.includes(mode)?'checked':'')+' '+(modes.includes(mode)?'':'disabled')+'> '+(mode==='quick'?'普通模式':'专业模式')+(modes.includes(mode)?'':'（不可用）')+'</label>').join('')+'</div><label class="mode-choice"><input type="checkbox" id="profileDefault"> 保存后设为默认</label><details><summary>参数与问题详情</summary><ul>'+params.map(param=>'<li>'+escapeHtml(param.name)+' · '+escapeHtml(param.type)+' · node '+escapeHtml(param.nodeId)+' / '+escapeHtml(param.inputName)+'</li>').join('')+issues.map(issue=>'<li class="issue">'+escapeHtml(typeof issue==='string'?issue:JSON.stringify(issue))+'</li>').join('')+'</ul><p class="hint">LoRA：'+escapeHtml(loras.map(item=>item.loraName).join('、')||'无')+'</p></details>';
  $('#inspectSheet').classList.add('on');$('#scrim').classList.add('on');$('#inspectSheet').inert=false;
}
function closeInspection(){const sheet=$('#inspectSheet');if(sheet){sheet.classList.remove('on');sheet.inert=true;}$('#scrim').classList.remove('on');inspection=null;}
async function inspectWorkflow(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;try{const workflow=JSON.parse(await file.text());const result=await api(API+'/workflows/inspect',{method:'POST',body:JSON.stringify(workflow)});openInspection(result,file.name);}catch(error){toast(error.message);}}
async function saveProfile(){if(!inspection)return;const modes=$$('input[name="confirmedMode"]:checked').map(input=>input.value);if(modes.length===0){toast('至少选择一个可用模式');return;}try{await api(API+'/workflows',{method:'POST',body:JSON.stringify({inspectionId:inspection.inspectionId,name:$('#profileName').value.trim(),confirmedModes:modes,setAsDefault:$('#profileDefault').checked})});closeInspection();toast('工作流档案已保存');await refreshAll();}catch(error){toast(error.message);}}
function openDirectory(){const sheet=$('#directorySheet');sheet.classList.add('on');sheet.inert=false;$('#scrim').classList.add('on');loadDrives();}
function closeDirectory(){const sheet=$('#directorySheet');sheet.classList.remove('on');sheet.inert=true;$('#scrim').classList.remove('on');}
function renderDirectory(path,entries,isDriveList=false){currentDirectory=path;const body=$('.sheet-body',$('#directorySheet'));const head=$('#directoryTitle');head.textContent='选择图库根目录';const crumb=path?'<div class="path-crumb">当前：'+escapeHtml(path)+'</div>':'';const up=path?'<button class="directory-item" data-up="1">↑ 返回上级</button>':'';body.innerHTML='<p class="hint">通过 Server 返回的 Windows 盘符逐级选择，也可以在当前位置新建目录。</p>'+crumb+up+(entries.length?entries.map(item=>'<button class="directory-item" data-path="'+escapeHtml(item.path)+'" '+(item.readable===false?'disabled':'')+'>'+escapeHtml(item.label||item.name||item.path)+(item.readable===false?' · 不可读':'')+'</button>').join(''):'<p class="hint">此目录下没有子目录。</p>');
  $$('.sheet-foot',$('#directorySheet'))[0].innerHTML='<button class="btn" id="newDirectory" '+(isDriveList?'disabled':'')+'>在当前位置新建目录</button><span class="foot-spacer"></span><button class="btn" id="cancelSheet">取消</button><button class="btn primary" id="confirmDirectory" '+(isDriveList?'disabled':'')+'>选择此目录</button>';
  $$('[data-path]',body).forEach(button=>button.addEventListener('click',()=>{if(button.disabled)return;listDirectory(button.dataset.path);}));
  $('[data-up]',body)?.addEventListener('click',()=>path?listDirectory(parentPath(path)):loadDrives());
  $('#newDirectory').addEventListener('click',async()=>{if(!currentDirectory){toast('先选择一个盘符或目录');return;}const name=prompt('新建目录名称');if(name===null||!name.trim())return;try{await api(API+'/filesystem/directories',{method:'POST',body:JSON.stringify({parentPath:currentDirectory,name:name.trim()})});toast('目录已创建');await listDirectory(currentDirectory);}catch(error){toast(error.message);}});
  $('#cancelSheet').addEventListener('click',closeDirectory);
  $('#confirmDirectory').addEventListener('click',async()=>{if(!currentDirectory)return;try{await api(API+'/storage/root',{method:'PUT',body:JSON.stringify({path:currentDirectory})});closeDirectory();toast('图库根目录已更新');await refreshAll();}catch(error){toast(error.message);}});
}
function parentPath(path){const clean=path.replace(/[\\/]+$/,'');if(/^[A-Za-z]:$/.test(clean))return'';const index=Math.max(clean.lastIndexOf('\\'),clean.lastIndexOf('/'));if(index<2)return clean.slice(0,2)+'\\';return clean.slice(0,index);}
async function loadDrives(){try{const result=await api(API+'/filesystem/drives');drives=result.drives||[];renderDirectory('',drives.map(drive=>({path:drive.path,label:drive.label||drive.path,readable:drive.readable})),true);}catch(error){toast(error.message);}}
async function listDirectory(path){try{const result=await api(API+'/filesystem/directories?path='+encodeURIComponent(path));renderDirectory(result.path,result.directories||[]);}catch(error){toast(error.message);}}
function renderDiagnostics(backupList,diagnostics,status){backups=backupList.items||[];const entries=diagnostics.entries||[];const comfy=status.comfy||{};const storage=status.storage||{};$('#diagnosticsPanel').innerHTML='<div class="card-grid">'+
  '<article class="card"><div class="card-head"><h2>本机备份</h2><span>不含图库图片</span></div><p class="hint">备份包含设置、工作流档案与偏好；不会复制图库图片。</p><div class="actions"><button class="btn primary" id="createBackup">创建备份</button></div></article>'+
  '<article class="card"><div class="card-head"><h2>恢复数据</h2><span>先验证再导入</span></div><p class="hint">恢复前检查格式版本、时间与完整性；失败不会破坏当前数据。</p><label class="field"><span>选择已有备份</span><select id="backupSelect">'+(backups.length?backups.map(item=>'<option value="'+escapeHtml(item.fileName)+'" '+(!item.available?'disabled':'')+'>'+escapeHtml(localDate(item.createdAt))+' · '+escapeHtml(item.profileCount)+' 个档案'+(item.available?'':' · 文件缺失')+'</option>').join(''):'<option value="">暂无备份</option>')+'</select></label><div class="actions"><button class="btn" id="restoreBackup" '+(backups.some(item=>item.available)?'':'disabled')+'>校验并恢复</button></div></article>'+
  '<article class="card wide"><div class="card-head"><h2>诊断摘要</h2><span>'+((comfy.connected&&storage.writable)?'服务状态正常':'存在需要处理的状态')+'</span></div><div class="row"><div class="row-copy"><span class="row-label">ComfyUI API 与节点</span></div><span class="status-line '+(comfy.connected?'':'error')+'">'+(comfy.connected?'连接正常':'无法连接')+'</span></div><div class="row"><div class="row-copy"><span class="row-label">图库目录与磁盘</span></div><span class="status-line '+(storage.writable?'':'warn')+'">'+(storage.writable?'可写':'未配置或不可写')+'</span></div><div class="row"><div class="row-copy"><span class="row-label">工作流档案</span><span class="row-desc">'+escapeHtml(status.workflows?.count||0)+' 个档案 · 当前默认 '+escapeHtml(status.workflows?.defaultWorkflowId||'未设置')+'</span></div><span class="status-line">已同步</span></div></article>'+
  '<article class="card wide"><div class="card-head"><h2>脱敏运行日志</h2><span>不记录密码、Token、密钥或完整提示词</span></div><div class="log-list">'+(entries.length?entries.slice(-30).reverse().map(entry=>'<div class="log-row"><span class="log-time">'+escapeHtml(localDate(entry.at))+'</span><span class="log-level '+(entry.level==='warn'?'warn':'')+'">'+escapeHtml(entry.level.toUpperCase())+'</span><span class="log-message">'+escapeHtml(entry.message)+'</span></div>').join(''):'<p class="hint">暂无诊断记录。</p>')+'</div></article></div>';
  $('#createBackup').addEventListener('click',createBackup);
  $('#restoreBackup').addEventListener('click',restoreBackup);
}
async function refreshDiagnostics(){try{const [backupList,diagnostics,status]=await Promise.all([api('/local/api/backups'),api('/local/api/logs/diagnostics'),api(API+'/status')]);renderDiagnostics(backupList,diagnostics,status);}catch(error){toast(error.message);}}
async function createBackup(){const button=$('#createBackup');button.disabled=true;try{const result=await api('/local/api/backups',{method:'POST'});toast('备份已创建：'+result.fileName);await refreshDiagnostics();}catch(error){toast(error.message);}finally{button.disabled=false;}}
async function restoreBackup(){const fileName=$('#backupSelect').value;if(!fileName){toast('请先选择一个可用备份');return;}if(!confirm('恢复此备份会替换当前设置、工作流档案和偏好，并写入备份里的工作流 JSON。继续吗？'))return;try{const result=await api('/local/api/backups/restore',{method:'POST',body:JSON.stringify({fileName})});toast('备份恢复完成');await refreshAll();}catch(error){toast(error.message);}}
async function refreshAll(){if(!token)return;try{const [service,config,status,ai,account,workflows]=await Promise.all([api('/local/api/service'),api('/local/api/config'),api(API+'/status'),api(API+'/ai/settings'),api(API+'/auth/account'),api(API+'/workflows')]);$('#serverBadge').textContent='Server '+(service.server?.running?'运行中':'离线');$('#ownerName').textContent=(account.username||'')+' · 已登录';renderOverview(status,service,config.config||{},workflows);if(currentView==='services')renderServices(service,config.config||{},ai,account);if(currentView==='content')renderContent(status.storage||{},workflows);if(currentView==='diagnostics')await refreshDiagnostics();}catch(error){if(token)toast(error.message);else showLogin();}}
$('#workflowFile').addEventListener('change',inspectWorkflow);
$('#closeSheet').addEventListener('click',closeDirectory);
$('#scrim').addEventListener('click',()=>{closeDirectory();closeInspection();});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){closeDirectory();closeInspection();}});
if(!token)showLogin();else{refreshAll();}
refreshTimer=window.setInterval(()=>{if(token){api(API+'/status').then(status=>{if(currentView==='overview')refreshAll();}).catch(()=>{});}},30000);

