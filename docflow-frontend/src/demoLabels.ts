import type { Project } from './services/contract'

// Local presentation only. Never persist an unchanged alias on edit.
const samples:Record<string,[string,string,string,string]> = {
  "project-demo-a1": [
    "联调项目 A1",
    "示例发行人 A1",
    "恒驱电机上市申报 A1",
    "杭州恒驱电机股份有限公司"
  ],
  "project-demo-a2": [
    "联调项目 A2",
    "示例发行人 A2",
    "大连北方膜材挂牌申请 A2",
    "大连北方高分子膜材料股份有限公司"
  ],
  "project-demo-b1": [
    "联调项目 B1",
    "示例发行人 B1",
    "康适达医疗定向发行 B1",
    "深圳市康适达医疗器械股份有限公司"
  ],
  "project-demo-b2": [
    "联调项目 B2",
    "示例发行人 B2",
    "中科光谱上市申报 B2",
    "武汉中科光谱技术股份有限公司"
  ],
  "7b62e090-38aa-4f6c-805b-646c2f858209": [
    "复核联调 16:19:54",
    "测试发行人",
    "成都智能装备挂牌申请 A3",
    "成都西部智能装备股份有限公司"
  ],
  "c4e9a0c5-5d2a-4955-8504-b0de3a27272f": [
    "复核联调 16:30:04",
    "测试发行人",
    "华东传动定向发行 A4",
    "常州华东传动科技股份有限公司"
  ],
  "47d1f288-ad1e-4d08-b78f-38eb1389b210": [
    "复核联调 16:34:24",
    "测试发行人",
    "瑞普生物诊断上市申报 A5",
    "安徽瑞普生物诊断技术股份有限公司"
  ],
  "1936b4a7-e4d6-46fa-82bc-fe0dea9258f2": [
    "复核联调 16:42:07",
    "测试发行人",
    "科仪自动化挂牌申请 A6",
    "南京科仪工业自动化股份有限公司"
  ],
  "bcca1978-e716-4d3f-bdf9-09dc4507d018": [
    "复核联调 16:47:32",
    "测试发行人",
    "新动力储能定向发行 A7",
    "珠海新动力储能系统股份有限公司"
  ],
  "b3f57b16-af92-4e65-acea-a1e6a7d647ca": [
    "复核联调 16:47:59",
    "测试发行人",
    "芯联智控上市申报 A8",
    "无锡芯联智控半导体股份有限公司"
  ],
  "91f7ea77-8483-4a73-a36f-078402a0817f": [
    "复核联调 16:48:57",
    "测试发行人",
    "松江种业挂牌申请 A9",
    "黑龙江松江现代种业股份有限公司"
  ],
  "0fa41be9-4de5-47ab-9673-2bf6a0f1a00c": [
    "复核联调 16:54:11",
    "测试发行人",
    "博泰微电子定向发行 A10",
    "上海博泰微电子股份有限公司"
  ],
  "b463404a-2f71-467c-8c41-74f7fe78d1d9": [
    "底稿核查与复核演示 17:05:28",
    "测试发行人",
    "合肥协作机器人上市申报 A11",
    "合肥协作机器人科技股份有限公司"
  ],
  "1a1bab9d-d126-4920-b530-b5ccb84aec07": [
    "复核联调 09:36:38",
    "测试发行人",
    "绿环水务挂牌申请 A12",
    "浙江绿环水务科技股份有限公司"
  ],
  "e014ba23-0fbb-47eb-ae06-4701af660b73": [
    "复核联调 09:36:46",
    "测试发行人",
    "威海海工复材定向发行 A13",
    "威海海工复合材料股份有限公司"
  ]
}
// Reserve distinct identities for demo issuers. Other IDs remain stable across sorting and reloads.
const demoIndex = new Map(Object.keys(samples).map((id, i)=>[id,i]))
demoIndex.set('1c2b234a-d94a-41cf-b112-babb5ac74342',15)
demoIndex.set('3c9ce515-7b56-445d-96d4-a33984b6b5d7',16)
demoIndex.set('52c21b6b-da78-44d1-a596-2861e4ab0779',17)
demoIndex.set('b1ef1d93-d75c-41fd-a29e-443a61f8e75b',18)
export function markIndex(id:string){
 return demoIndex.get(id) ?? [...id].reduce((n,ch)=>(Math.imul(n,31)+ch.charCodeAt(0))>>>0,0)
}
export function present(p:Project):Project {
 const x=samples[p.id]
 if(!x) return p
 return {...p,name:p.name===x[0]?x[2]:p.name,issuer:p.issuer===x[1]?x[3]:p.issuer}
}
export function editValues(raw:Project,name:string,issuer:string){
 const view=present(raw)
 return {name:name===view.name?raw.name:name,issuer:issuer===view.issuer?raw.issuer:issuer,version:raw.version}
}
export function organization(id:string){
 return ({'org-demo-a':'保荐机构 A','org-demo-b':'保荐机构 B','org-demo-internal':'审核机构'} as Record<string,string>)[id]||id
}
export function account(name:string){
 return ({'user-demo-internal':'审核员','System':'系统任务','联调审核员':'审核员','联调用户 A':'外部用户 A','联调用户 B':'外部用户 B'} as Record<string,string>)[name]||name
}
