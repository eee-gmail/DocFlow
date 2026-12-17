import {request} from './api'

export type Message={id:string;userId:string;role:'INTERNAL'|'EXTERNAL';time:string;text:string}
export type Annotation=Message & {
  fileId:string;revisionNo:number;page:number;quote?:string;x?:number;y?:number;resolved:boolean;replies:Message[]
}
export type EditAnnotation={text:string;page:number;quote?:string;x?:number;y?:number}
  |{parentId:string;text:string}|{parentId:string;resolved:boolean}
const url=(fileId:string)=>'/files/'+encodeURIComponent(fileId)+'/annotations'
export const annotations={
  list:(fileId:string)=>request<Annotation[]>(url(fileId)),
  edit:(fileId:string,body:EditAnnotation,key:string)=>request<Annotation>(url(fileId),'POST',body,{key}),
}
