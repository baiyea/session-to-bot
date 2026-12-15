import {startDaemon} from '../../dist/core/backend/main.js'
import {requestControl} from '../../dist/core/backend/ipc/client.js'
import {z} from 'zod'
import {createInterface} from 'node:readline'
if(!process.env.SESSION_TO_BOT_HOME)throw Error('isolated home required')
const platform={
 description:{id:'demo',name:'模拟',setup:'manual',fields:[{key:'name',label:'名称',required:true,sensitive:false,type:'text'}]},
 schema:z.strictObject({name:z.string().min(1)}),
 auth:{async start({name}){return {state:'success',robot:{name,account:name,credentials:{token:'never-return'}}}}},
 async test(){},
 create(robot,receive){
 let active=false
 return {isConnected:()=>active,async connect(){
 active=true
 receive({messageId:'m',chat:{robotId:robot.id,chatId:'chat'},replyTarget:{type:'direct',id:'chat'},text:'hello'})
 },async disconnect(){active=false},
 async sendMessage(target,text){
 if(target.id!=='chat')throw Error()
 for(const part of text.split('|'))if(target.isCurrent())target.onSent(part,Date.now())
 }}
 }}
const agent={id:'demo',name:'模拟 Agent',async getSession(id){return {id,name:'项目 '+id}},async listSessions(){return Promise.all(['A','B'].map(id=>this.getSession(id)))},async sendMessage(){return {success:true,text:'第一段|第二段'}}}
const daemon=await startDaemon(undefined,new Map([['demo',platform]]),new Map([['demo',agent]]))
try{
 for(let i=0;i<2;i++){
 const result=await requestControl({command:'web.open'})
 if(!result.ok)throw Error(result.code)
 console.log(result.data.url)
 }
 for await(const line of createInterface({input:process.stdin})){if(line==='exit')break}
}finally{await daemon.shutdown()}
