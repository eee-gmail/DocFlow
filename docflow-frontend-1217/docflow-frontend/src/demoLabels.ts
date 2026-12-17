import type { Project } from './services/contract'

// Local presentation only. Never persist an unchanged alias on edit.
const samples:Record<string,[string,string,string,string]> = {
  "project-demo-a1": [
    "联调项目 A1",
    "示例发行人 A1",
    "澄川精密上市申报 A1",
    "澄川精密股份有限公司"
  ],
  "project-demo-a2": [
    "联调项目 A2",
    "示例发行人 A2",
    "云岑新材挂牌申请 A2",
    "云岑新材股份有限公司"
  ],
  "project-demo-b1": [
    "联调项目 B1",
    "示例发行人 B1",
    "沐衡医疗定向发行 B1",
    "沐衡医疗股份有限公司"
  ],
  "project-demo-b2": [
    "联调项目 B2",
    "示例发行人 B2",
    "星浦光电上市申报 B2",
    "星浦光电股份有限公司"
  ],
  "7b62e090-38aa-4f6c-805b-646c2f858209": [
    "复核联调 16:19:54",
    "测试发行人",
    "启岳智造挂牌申请 A3",
    "启岳智造股份有限公司"
  ],
  "c4e9a0c5-5d2a-4955-8504-b0de3a27272f": [
    "复核联调 16:30:04",
    "测试发行人",
    "砺海传动定向发行 A4",
    "砺海传动股份有限公司"
  ],
  "47d1f288-ad1e-4d08-b78f-38eb1389b210": [
    "复核联调 16:34:24",
    "测试发行人",
    "青屿生物上市申报 A5",
    "青屿生物股份有限公司"
  ],
  "1936b4a7-e4d6-46fa-82bc-fe0dea9258f2": [
    "复核联调 16:42:07",
    "测试发行人",
    "和序仪器挂牌申请 A6",
    "和序仪器股份有限公司"
  ],
  "bcca1978-e716-4d3f-bdf9-09dc4507d018": [
    "复核联调 16:47:32",
    "测试发行人",
    "远辰储能定向发行 A7",
    "远辰储能股份有限公司"
  ],
  "b3f57b16-af92-4e65-acea-a1e6a7d647ca": [
    "复核联调 16:47:59",
    "测试发行人",
    "知澜半导体上市申报 A8",
    "知澜半导体股份有限公司"
  ],
  "91f7ea77-8483-4a73-a36f-078402a0817f": [
    "复核联调 16:48:57",
    "测试发行人",
    "瑞禾农科挂牌申请 A9",
    "瑞禾农科股份有限公司"
  ],
  "0fa41be9-4de5-47ab-9673-2bf6a0f1a00c": [
    "复核联调 16:54:11",
    "测试发行人",
    "瀚舟微电定向发行 A10",
    "瀚舟微电股份有限公司"
  ],
  "b463404a-2f71-467c-8c41-74f7fe78d1d9": [
    "底稿核查与复核演示 17:05:28",
    "测试发行人",
    "松庭机器人上市申报 A11",
    "松庭机器人股份有限公司"
  ],
  "1a1bab9d-d126-4920-b530-b5ccb84aec07": [
    "复核联调 09:36:38",
    "测试发行人",
    "嘉沅环保挂牌申请 A12",
    "嘉沅环保股份有限公司"
  ],
  "e014ba23-0fbb-47eb-ae06-4701af660b73": [
    "复核联调 09:36:46",
    "测试发行人",
    "澜石复材定向发行 A13",
    "澜石复材股份有限公司"
  ]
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
 return ({'联调审核员':'审核员','联调用户 A':'外部用户 A','联调用户 B':'外部用户 B'} as Record<string,string>)[name]||name
}
