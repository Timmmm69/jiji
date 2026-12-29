import {start,unavailable} from './app.mjs'
export async function enter(send,app){
 const state=await send({action:'age.status'})
 if(!state?.ok)return unavailable(state?.error)
 if(state.data?.adult)return start(send,app)
 const root=document.querySelector('#app')
 root.innerHTML='<section class="age"><div class="age-card"><img src="/oblako.jpg" width="112" height="112" alt="Облако"><div class="age-tag">18+</div><h1>Вам уже есть 18 лет?</h1><p>Магазин работает на Мадагаскаре. При получении понадобится документ, подтверждающий возраст.</p><button type="button" id="adult">Да, мне есть 18 лет</button><button type="button" id="exit">Мне нет 18 лет</button></div></section>'
 const adult=document.querySelector('#adult')
 const exit=document.querySelector('#exit')
 exit.onclick=()=>{root.textContent='Магазин доступен только с 18 лет.';app?.close?.()}
 adult.onclick=async()=>{
  adult.disabled=exit.disabled=true
  const answer=await send({action:'age.confirm',input:{adult:true}})
  if(!answer?.ok||!answer?.data?.adult)return unavailable(answer?.error)
  return start(send,app)
 }
}
