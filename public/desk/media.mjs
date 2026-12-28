import { h, btn, card, stack, row, split, note, field, form, submit, title, check } from './ui.mjs'

const name=p=>[p.title,p.label].filter(Boolean).join(' · ')
const picture=(src,size=108)=>h('img',{src,alt:'',width:size,height:size,decoding:'async',class:'dp-image'})

export function scanner(ctx,onRead){
  if(!globalThis.BarcodeDetector||!globalThis.createImageBitmap)return false
  const file=h('input',{type:'file',hidden:true,accept:'image/*',capture:'environment',onchange:async()=>{
    let bitmap
    try{
      const image=file.files[0]
      if(!image)return
      bitmap=await createImageBitmap(image)
      const [result]=await new BarcodeDetector().detect(bitmap)
      if(!ctx.active())return
      if(result?.rawValue)onRead(result.rawValue.slice(0,300))
      else ctx.notify('Код не найден. Попробуйте ещё раз или введите вручную.')
    }catch{ctx.notify('Не удалось прочитать код. Введите его вручную.')}
    finally{bitmap?.close();file.value=''}
  }})
  return row(file,btn('Сканировать бирку',()=>file.click(),'quiet'))
}

function cropper(src,accept,cancel){
  const img=new Image(),canvas=h('canvas',{width:640,height:640,class:'dp-crop'})
  const draw=()=>{
    if(!img.naturalWidth)return
    const size=Math.min(img.width,img.height)/zoom.value
    const left=(img.width-size)*x.value/100,top=(img.height-size)*y.value/100
    canvas.getContext('2d').drawImage(img,left,top,size,size,0,0,640,640)
  }
  const slider=(min,max,step,value)=>h('input',{type:'range',min,max,step,value,oninput:draw})
  const zoom=slider(1,4,.1,1),x=slider(0,100,1,50),y=slider(0,100,1,50)
  img.onload=draw
  img.onerror=cancel
  img.src=src
  function done(){
    if(!img.naturalWidth)return
    const small=h('canvas',{width:72,height:72})
    small.getContext('2d').drawImage(canvas,0,0,72,72)
    const compress=(surface,limit)=>{
      for(let quality=.84;quality>=.14;quality-=.1){
        const result=surface.toDataURL('image/jpeg',quality)
        if(result.length<limit)return result
      }
      return ''
    }
    const image=compress(canvas,66000),thumb=compress(small,4400)
    if(!image||!thumb)return cancel()
    accept({image,thumb})
  }
  return stack(canvas,field('Масштаб',zoom),field('По горизонтали',x),field('По вертикали',y),
    row(btn('Применить кадр',done,'primary'),btn('Отмена',()=>cancel(false))))
}

async function editor(ctx,p,scope,target){
  const {frames}=await ctx.call('goods.gallery',{id:p.id,scope})
  const list=stack(),crop=stack(),variant=scope==='variant'
  const description=h('textarea',{maxlength:400,rows:2,value:p.note||''})
  const extras=new Set(p.extras||[])
  let editing=false
  function cropAt(src,index){
    editing=true
    const close=()=>{editing=false;crop.replaceChildren()}
    crop.replaceChildren(cropper(src,frame=>{
      frames[index]=frame
      close();paint()
    },error=>{close();if(error!==false)ctx.notify('Не удалось обработать фото. Попробуйте другой снимок.')}))
  }
  const input=h('input',{type:'file',accept:'image/jpeg,image/png,image/webp',onchange:()=>{
    const file=input.files[0]
    input.value=''
    if(!file)return
    if(editing||frames.length>=6)return ctx.notify('Сначала завершите кадрирование или освободите место.')
    if(file.size>12e6||!/^image\/(jpeg|png|webp)$/.test(file.type))return ctx.notify('Нужен JPEG, PNG или WebP до 12 МБ.')
    const reader=new FileReader()
    reader.onload=()=>cropAt(reader.result,frames.length)
    reader.onerror=()=>ctx.notify('Ошибка чтения файла')
    reader.readAsDataURL(file)
  }})
  function paint(){
    input.disabled=frames.length>=6
    list.replaceChildren(...frames.map((f,i)=>row(picture(f.image),i===0?h('strong',null,'Главное'):
      btn('Сделать главным',()=>{if(!editing){frames.unshift(...frames.splice(i,1));paint()}}),
      btn('Кадрировать',()=>{if(!editing)cropAt(f.image,i)}),
      btn('Убрать',()=>{if(!editing){frames.splice(i,1);paint()}},'quiet'))))
  }
  paint()
  const choices=stack()
  const candidates=ctx.items.filter(x=>x.id!==p.id&&x.kind==='safe'&&x.channelAllowed)
  const query=h('input',{type:'search',placeholder:'Название или код',oninput:search})
  function search(){
    const q=query.value.trim().toLowerCase()
    choices.replaceChildren(...candidates.filter(x=>(name(x)+' '+x.id).toLowerCase().includes(q))
      .sort((a,b)=>Number(extras.has(b.id))-Number(extras.has(a.id))).slice(0,20)
      .map(x=>check(name(x),extras.has(x.id),on=>{
        if(on&&extras.size>=8){ctx.notify('Можно выбрать до восьми вариантов');search();return}
        if(on)extras.add(x.id)
        else extras.delete(x.id)
      })))
  }
  if(variant)search()
  target.replaceChildren(form(ctx,async()=>{
    if(editing)return ctx.notify('Завершите кадрирование')
    if(!variant&&!await ctx.confirm('Изменить фотографии серии?',note('Обновятся все варианты без своих фотографий.'),'Сохранить'))return
    await ctx.write('goods.changeMedia',{scope,id:p.id,version:p.version,frames,...(variant?{note:description.value,extras:[...extras]}:{})})
    ctx.notify('Сохранено')
    await ctx.refresh()
  },title(variant?'Вариант':'Серия'),note(variant?'Если убрать все кадры, появятся фотографии серии.':'Варианты со своими фотографиями сохранят их.'),
    list,field('Добавить фото · до 6 кадров',input),crop,
    variant&&field('Особенности этого варианта',description),
    variant&&h('details',null,h('summary',null,'Совместимые товары · до 8'),field('Найти вариант',query),choices),
    row(submit('Сохранить'),btn('Отмена',()=>target.replaceChildren()))))
}

export function media(ctx,p,restricted){
  const target=stack(),warnings=[
    !p.price&&'Не указана цена',
    (restricted||!p.channelAllowed)&&'Канал не допускает этот вариант',
    !(p.stock.free>0)&&'Нет свободных единиц для заявки',
    !!ctx.ui.config.fulfillment?.paused&&'Приём заказов приостановлен'
  ].filter(Boolean)
  const frames=row(...(p.thumb?[picture(p.thumb)]:[]))
  const panel=h('details',{class:'d-card'},h('summary',null,'Как увидит покупатель'),
    stack(frames,title(name(p)),p.brand&&note(p.brand),p.price&&ctx.ui.money(p.price),p.description,p.note,
      ...Object.values(p.attrs).filter(Boolean).map(note),note('Доступно · '+p.stock.free),
      warnings.length?stack(...warnings.map(x=>h('p',{class:'d-alert'},x))):note('Вариант готов к показу')))
  if(ctx.ui.can('content')&&p.imageScope)panel.addEventListener('toggle',()=>{
    if(panel.open)ctx.run(async()=>{
      const data=await ctx.call('goods.gallery',{id:p.id,scope:p.imageScope})
      frames.replaceChildren(...data.frames.map(x=>picture(x.image,180)))
    })
  })
  return card(split(title('Фотографии'),note((p.imageScope==='series'?'От серии · ':'Вариант · ')+p.imageCount)),
    panel,ctx.ui.can('content')&&row(btn('Фото и свойства варианта',()=>ctx.run(()=>editor(ctx,p,'variant',target))),
      btn('Фото серии',()=>ctx.run(()=>editor(ctx,p,'series',target)))),target)
}
