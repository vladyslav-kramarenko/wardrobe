import {McpServer,createMcpHandler} from '@modelcontextprotocol/server';
import {z} from 'zod';
import {AppError,WardrobeStore} from './store.mjs';
const wardrobeId=z.string().min(1).max(80);
const text=z.string().max(80).optional();
export function makeMcpHandler(db,actor) {
  const store=new WardrobeStore(db);
  const wrap=fn=>async args=>{
    try {return {content:[{type:'text',text:JSON.stringify(await fn(args))}]};}
    catch(error){return {isError:true,content:[{type:'text',text:error instanceof AppError?error.message:'Wardrobe operation failed'}]};}
  };
  return createMcpHandler(()=>{
    const server=new McpServer({name:'Wardrobe',version:'0.1.0'});
    server.registerTool('list_wardrobes',{description:'List only wardrobes you own or have been explicitly granted access to.',inputSchema:z.object({}),annotations:{readOnlyHint:true}},wrap(()=>store.lists(actor)));
    server.registerTool('list_items',{description:'List active items in an accessible wardrobe. Get its ID from list_wardrobes.',inputSchema:z.object({wardrobe_id:wardrobeId,limit:z.number().int().min(1).max(100).optional(),offset:z.number().int().min(0).max(1000000).optional()}),annotations:{readOnlyHint:true}},wrap(a=>store.listItems(actor,a.wardrobe_id,'',a.limit,a.offset)));
    server.registerTool('search_items',{description:'Search active items by name, brand, category, color, size, or notes within one accessible wardrobe.',inputSchema:z.object({wardrobe_id:wardrobeId,query:z.string().min(1).max(100),limit:z.number().int().min(1).max(100).optional(),offset:z.number().int().min(0).max(1000000).optional()}),annotations:{readOnlyHint:true}},wrap(a=>store.listItems(actor,a.wardrobe_id,a.query,a.limit,a.offset)));
    server.registerTool('get_item',{description:'Get the details of one authorized item by ID, including archived items. Get IDs from list_items.',inputSchema:z.object({wardrobe_id:wardrobeId,item_id:wardrobeId}),annotations:{readOnlyHint:true}},wrap(a=>store.getItem(actor,a.wardrobe_id,a.item_id)));
    if(actor.scopes.includes('mcp:write'))server.registerTool('add_item',{
      description:'Add a real garment only after the user confirms which wardrobe and details. Use a stable unique request_id for retries; never invent missing brand, color or size.',
      inputSchema:z.object({wardrobe_id:wardrobeId,request_id:z.string().min(1).max(100),name:z.string().min(1).max(120),category:z.string().min(1).max(40),color:text,brand:text,size:text,notes:z.string().max(1000).optional()}),
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true}
    },wrap(a=>store.add(actor,a.wardrobe_id,a,a.request_id)));
    return server;
  },{legacy:'stateless'});
}
