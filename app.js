(() => {
  "use strict";
  const STORAGE_KEY = "futsalIntervalTimer.settings.v1";
  const LIMITS = { preparation:[0,60], play:[10,3600], rest:[0,1800], sets:[1,99] };
  const DEFAULTS = { preparationSeconds:10, playSeconds:300, restSeconds:60, totalSets:8, volume:80, countdownSound:true, vibration:true, wakeLock:true };
  const PHASE_NAMES = { idle:"開始前", preparation:"準備", play:"プレー", rest:"休憩", paused:"一時停止", completed:"完了" };
  const $ = id => document.getElementById(id);
  const ui = { preparation:$('preparationSeconds'), playMin:$('playMinutes'), playSec:$('playSeconds'), restMin:$('restMinutes'), restSec:$('restSeconds'), sets:$('totalSets'), volume:$('volume'), volumeOutput:$('volumeOutput'), countdown:$('countdownSound'), vibration:$('vibration'), wakeLock:$('wakeLock'), phase:$('phaseLabel'), time:$('timeDisplay'), set:$('setDisplay'), progress:$('progressBar'), progressTrack:document.querySelector('.progress-track'), message:$('statusMessage'), primary:$('primaryButton'), next:$('nextButton'), reset:$('resetButton'), settingsToggle:$('settingsToggle'), settingsPanel:$('settingsPanel'), lock:$('settingsLock'), error:$('formError'), resetDialog:$('resetDialog'), announcer:$('announcer'), capability:$('capabilityStatus') };
  let settings = {...DEFAULTS};
  let state = { phase:"idle", phaseBeforePause:null, currentSet:1, phaseEnd:0, remainingMs:DEFAULTS.playSeconds*1000, phaseDurationMs:DEFAULTS.playSeconds*1000, running:false, lastCountdownSecond:null };
  let audioContext = null, wakeLockSentinel = null, tickHandle = null;

  function clampInteger(value,min,max){ const n=Number(value); return Number.isInteger(n)&&n>=min&&n<=max?n:null; }
  function readSettings(){
    const prep=clampInteger(ui.preparation.value,0,60), pm=clampInteger(ui.playMin.value,0,60), ps=clampInteger(ui.playSec.value,0,59), rm=clampInteger(ui.restMin.value,0,30), rs=clampInteger(ui.restSec.value,0,59), sets=clampInteger(ui.sets.value,1,99), volume=clampInteger(ui.volume.value,0,100);
    if([prep,pm,ps,rm,rs,sets,volume].some(v=>v===null)) return {error:"入力欄に、表示されている範囲内の整数を入力してください。"};
    const play=pm*60+ps, rest=rm*60+rs;
    if(play<LIMITS.play[0]||play>LIMITS.play[1]) return {error:"プレー時間は10秒から60分の範囲で設定してください。"};
    if(rest>LIMITS.rest[1]) return {error:"休憩時間は30分以内で設定してください。"};
    return {value:{preparationSeconds:prep,playSeconds:play,restSeconds:rest,totalSets:sets,volume,countdownSound:ui.countdown.checked,vibration:ui.vibration.checked,wakeLock:ui.wakeLock.checked}};
  }
  function applySettings(value){
    settings={...DEFAULTS,...value}; ui.preparation.value=settings.preparationSeconds; ui.playMin.value=Math.floor(settings.playSeconds/60); ui.playSec.value=settings.playSeconds%60; ui.restMin.value=Math.floor(settings.restSeconds/60); ui.restSec.value=settings.restSeconds%60; ui.sets.value=settings.totalSets; ui.volume.value=settings.volume; ui.volumeOutput.value=`${settings.volume}%`; ui.countdown.checked=settings.countdownSound; ui.vibration.checked=settings.vibration; ui.wakeLock.checked=settings.wakeLock;
  }
  function loadSettings(){ try{ const saved=JSON.parse(localStorage.getItem(STORAGE_KEY)); if(saved&&typeof saved==="object") applySettings(saved); else applySettings(DEFAULTS); }catch{ applySettings(DEFAULTS); } const result=readSettings(); if(result.value) settings=result.value; else applySettings(DEFAULTS); }
  function saveSettings(){ localStorage.setItem(STORAGE_KEY,JSON.stringify(settings)); }
  function formatTime(ms){ const total=Math.max(0,Math.ceil(ms/1000)); return `${String(Math.floor(total/60)).padStart(2,'0')}:${String(total%60).padStart(2,'0')}`; }
  function phaseDuration(phase){ return phase==="preparation"?settings.preparationSeconds*1000:phase==="play"?settings.playSeconds*1000:phase==="rest"?settings.restSeconds*1000:0; }
  function announce(text){ ui.announcer.textContent=""; setTimeout(()=>ui.announcer.textContent=text,20); }
  function setStatus(text){ ui.message.textContent=text; }
  function lockSettings(locked){ document.querySelectorAll('#settingsPanel input').forEach(el=>el.disabled=locked); ui.lock.textContent=locked?"実行中は変更不可":"変更できます"; }
  function render(){
    const shownPhase=state.phase; document.body.dataset.phase=shownPhase; ui.phase.textContent=PHASE_NAMES[shownPhase]; ui.time.textContent=formatTime(state.remainingMs); ui.set.textContent=`セット ${Math.min(state.currentSet,settings.totalSets)} / ${settings.totalSets}`;
    const pct=state.phaseDurationMs?Math.max(0,Math.min(100,(1-state.remainingMs/state.phaseDurationMs)*100)):0; ui.progress.style.width=`${pct}%`; ui.progressTrack.setAttribute('aria-valuenow',String(Math.round(pct)));
    ui.primary.textContent=state.phase==="idle"?"スタート":state.phase==="paused"?"再開":state.phase==="completed"?"もう一度":"一時停止"; ui.next.disabled=!state.running; lockSettings(state.running||state.phase==="paused");
  }
  async function ensureAudio(){ try{ const AC=window.AudioContext||window.webkitAudioContext; if(!AC)return; audioContext??=new AC(); if(audioContext.state==="suspended") await audioContext.resume(); }catch{} }
  function tone(frequency,duration=0.12,delay=0,type='sine',level=1){ if(!audioContext||settings.volume===0)return; try{ const at=audioContext.currentTime+delay,osc=audioContext.createOscillator(),gain=audioContext.createGain(); osc.type=type; osc.frequency.setValueAtTime(frequency,at); gain.gain.setValueAtTime(0.0001,at); gain.gain.exponentialRampToValueAtTime(Math.max(.0001,settings.volume/100*.20*level),at+.008); gain.gain.setValueAtTime(Math.max(.0001,settings.volume/100*.16*level),Math.max(at+.009,at+duration-.035)); gain.gain.exponentialRampToValueAtTime(.0001,at+duration); osc.connect(gain).connect(audioContext.destination); osc.start(at); osc.stop(at+duration+.02); }catch{} }
  function buzzer(duration=0.75,delay=0){ tone(155,duration,delay,'square',1); tone(165,duration,delay,'sawtooth',.48); }
  function phaseSound(kind){ if(kind==='play'){buzzer(.62,0);buzzer(.62,.78);}else if(kind==='rest'){buzzer(1.15,0);}else if(kind==='completed'){buzzer(.48,0);buzzer(.48,.62);buzzer(1.25,1.24);}else{tone(660,.30,0,'square',.65);tone(660,.38,.36,'square',.65);} }
  async function requestWakeLock(){ if(!settings.wakeLock||!state.running||document.visibilityState!=="visible"||!("wakeLock" in navigator))return; try{ wakeLockSentinel=await navigator.wakeLock.request("screen"); wakeLockSentinel.addEventListener("release",()=>wakeLockSentinel=null); }catch{ setStatus("画面消灯防止は利用できません。タイマーは継続します。"); } }
  async function releaseWakeLock(){ if(wakeLockSentinel){ try{ await wakeLockSentinel.release(); }catch{} wakeLockSentinel=null; } }
  function beginPhase(phase,durationMs,carryMs=0,notify=true){ state.phase=phase; state.running=true; state.phaseDurationMs=durationMs; state.phaseEnd=Date.now()+durationMs-carryMs; state.remainingMs=Math.max(0,durationMs-carryMs); state.lastCountdownSecond=null; if(notify){phaseSound(phase);} announce(`${PHASE_NAMES[phase]}、セット${state.currentSet}`); setStatus(`${PHASE_NAMES[phase]}中`); render(); requestWakeLock(); }
  function complete(){ state.phase="completed";state.running=false;state.remainingMs=0;state.phaseDurationMs=0;state.currentSet=settings.totalSets;phaseSound("completed");releaseWakeLock();announce("全セット完了");setStatus("おつかれさまでした");render(); }
  function advancePhase(carryMs=0,notify=true){
    let guard=0;
    while(guard++<300){
      if(state.phase==="preparation"){ beginPhase("play",phaseDuration("play"),carryMs,notify); return; }
      if(state.phase==="play"){
        if(state.currentSet>=settings.totalSets){ complete(); return; }
        if(settings.restSeconds===0){ state.currentSet++; state.phase="rest"; carryMs=Math.max(0,carryMs); continue; }
        beginPhase("rest",phaseDuration("rest"),carryMs,notify); return;
      }
      if(state.phase==="rest"){ state.currentSet++; beginPhase("play",phaseDuration("play"),carryMs,notify); return; }
      return;
    }
    complete();
  }
  function reconcile(){
    if(!state.running)return;
    let overdue=Date.now()-state.phaseEnd, guard=0;
    while(overdue>=0&&state.running&&guard++<300){ const oldEnd=state.phaseEnd; advancePhase(overdue,true); if(!state.running)break; overdue=Date.now()-state.phaseEnd; if(state.phaseEnd===oldEnd)break; }
    if(state.running) state.remainingMs=Math.max(0,state.phaseEnd-Date.now());
  }
  function tick(){ if(!state.running)return; reconcile(); if(!state.running)return; state.remainingMs=Math.max(0,state.phaseEnd-Date.now()); const seconds=Math.ceil(state.remainingMs/1000); if(settings.countdownSound&&seconds>=1&&seconds<=10&&seconds!==state.lastCountdownSecond){tone(1050,.06);state.lastCountdownSecond=seconds;} render(); }
  async function start(){
    const result=readSettings(); if(result.error){ui.error.textContent=result.error;ui.error.hidden=false;ui.settingsPanel.hidden=false;ui.settingsToggle.setAttribute('aria-expanded','true');return;} ui.error.hidden=true;settings=result.value;saveSettings();await ensureAudio();state.currentSet=1;
    if(settings.preparationSeconds>0)beginPhase("preparation",phaseDuration("preparation"),0,false);else beginPhase("play",phaseDuration("play"),0,false); announce(`${PHASE_NAMES[state.phase]}を開始`);setStatus(`${PHASE_NAMES[state.phase]}中`);requestWakeLock();
  }
  function pause(){ reconcile(); if(!state.running)return;state.remainingMs=Math.max(0,state.phaseEnd-Date.now());state.phaseBeforePause=state.phase;state.phase="paused";state.running=false;releaseWakeLock();announce("一時停止");setStatus("一時停止中");render(); }
  function resume(){ state.phase=state.phaseBeforePause||"play";state.phaseEnd=Date.now()+state.remainingMs;state.running=true;state.lastCountdownSecond=null;announce(`${PHASE_NAMES[state.phase]}を再開`);setStatus(`${PHASE_NAMES[state.phase]}中`);render();requestWakeLock(); }
  function reset(){ state={phase:"idle",phaseBeforePause:null,currentSet:1,phaseEnd:0,remainingMs:settings.playSeconds*1000,phaseDurationMs:settings.playSeconds*1000,running:false,lastCountdownSecond:null};releaseWakeLock();setStatus("設定を確認してスタートしてください");announce("リセットしました");render(); }
  ui.primary.addEventListener('click',async()=>{if(state.phase==="idle"||state.phase==="completed")await start();else if(state.phase==="paused")resume();else pause();});
  ui.next.addEventListener('click',()=>{if(state.running){advancePhase(0,true);render();}});
  ui.reset.addEventListener('click',()=>{if(state.phase==="idle"){reset();return;} if(typeof ui.resetDialog.showModal==="function")ui.resetDialog.showModal();else if(confirm("タイマーをリセットしますか？"))reset();});
  ui.resetDialog.addEventListener('close',()=>{if(ui.resetDialog.returnValue==="confirm")reset();});
  ui.settingsToggle.addEventListener('click',()=>{const show=ui.settingsPanel.hidden;ui.settingsPanel.hidden=!show;ui.settingsToggle.setAttribute('aria-expanded',String(show));});
  document.querySelectorAll('#settingsPanel input').forEach(el=>el.addEventListener('change',()=>{ui.volumeOutput.value=`${ui.volume.value}%`;const result=readSettings();if(result.value&&!state.running&&state.phase!=="paused"){settings=result.value;saveSettings();if(state.phase==="idle"){state.remainingMs=settings.playSeconds*1000;state.phaseDurationMs=state.remainingMs;}ui.error.hidden=true;render();}}));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==="visible"){reconcile();render();requestWakeLock();}});
  window.addEventListener('beforeunload',releaseWakeLock);
  if('serviceWorker' in navigator) window.addEventListener('load',()=>navigator.serviceWorker.register('./service-worker.js').catch(()=>setStatus("オフライン機能を開始できませんでした。")));
  loadSettings(); state.remainingMs=settings.playSeconds*1000;state.phaseDurationMs=state.remainingMs;ui.capability.textContent=`通知音: ${window.AudioContext||window.webkitAudioContext?'対応':'非対応'} ／ 振動: ${'vibrate' in navigator?'対応':'非対応'} ／ 画面消灯防止: ${'wakeLock' in navigator?'対応':'非対応'}`;render();tickHandle=setInterval(tick,250);
})();