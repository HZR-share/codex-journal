// Public copy is assembled only from reviewed text. Private source strings are
// used as evidence for topics and never interpolated into public output.
type PublicRule={group:string;title:string;body:string;all:RegExp[]};
type PublicFacts={tasks:number;projects:number;tasksIncomplete:boolean;projectsIncomplete:boolean};
// Match these details within one title or sentence so unrelated tasks do not
// accidentally combine into a more specific claim.
const detailRules:PublicRule[]=[
 {group:'naming',title:'排查项目自动命名',all:[/项目/,/命名|重命名/,/自动|排查/],body:'检查项目自动命名的触发条件与相关工具是否可用。'},
 {group:'naming',title:'改善项目名称的可读性',all:[/项目/,/名称|命名/,/可读|直观|辨认/],body:'查看哪些项目名称难以辨认，梳理更容易理解的命名方式。'},
 {group:'timing',title:'探索赛车计时的百分秒显示',all:[/赛车|赛道/,/计时/,/百分秒|小数/],body:'探索如何在视频画面里将赛车计时显示到百分之一秒。'},
 {group:'image',title:'探索如何编辑已有图片',all:[/原图|现有图片|图像编辑/,/修改|编辑|控制/],body:'查看如何直接在已有图片上进行编辑。'},
 {group:'image',title:'辨析绘画文件和图片素材',all:[/绘画|图像|图片/,/文件|附件|素材/,/辨析|识别|对照/],body:'对照绘画文件和图片附件，尝试辨认素材之间的关系。'},
 {group:'release',title:'准备开源发布说明与安装方式',all:[/发布|开源/,/readme|安装|协议|许可证/i],body:'检查开源发布需要准备的说明文档、安装方式或许可信息。'},
 {group:'release',title:'检查代码仓库的发布准备',all:[/发布/,/github|仓库|开源/i],body:'梳理把代码发布到仓库前仍需处理的事项。'},
 {group:'archive',title:'清点归档内容与本地项目',all:[/清理|整理|梳理/,/归档/,/本地项目/],body:'查看已归档的内容和本地项目，重新梳理归档范围。'},
 {group:'build',title:'推进安卓安装包构建',all:[/apk|安卓安装包/i,/构建|打包/],body:'围绕安卓安装包推进构建，检查当前代码和打包流程。'},
 {group:'navigation',title:'调整全时段统计入口',all:[/全部时间|全时段/,/界面|入口|页面/],body:'查看覆盖全部日期的统计入口，检查它在页面上的位置和呈现方式。'},
 {group:'branding',title:'统一标签页图标与页面标题',all:[/标签页|网页/,/图标/,/标题/],body:'检查浏览器标签页上的图标和标题是否对应同一套站点标识。'},
 {group:'calendar',title:'梳理月、周、日视图切换',all:[/月视图|月历/,/周视图|周历/,/日视图|日历/],body:'查看月、周、日视图之间如何切换，以及切换后如何继续浏览对应日期。'},
 {group:'sync',title:'排查较早日期缺少同步记录',all:[/较早日期|旧日期|早期|历史/,/未同步|缺失|补录/],body:'检查较早日期的记录为何缺失，以及这些日期是否处在同步覆盖范围内。'},
 {group:'sync',title:'排查用量记录推送',all:[/token|令牌|用量/i,/推送/,/排查|失败|异常/],body:'追踪本地用量记录的推送过程，检查数据在哪个环节未按预期更新。'},
 {group:'billing',title:'梳理缓存用量的计价方式',all:[/缓存/,/计费|计价|费用|单价|成本/],body:'查看缓存用量如何计入费用，以及它在费用统计中如何单独呈现。'},
 {group:'billing',title:'探索费用估算模块',all:[/计费|费用/,/模块|新增|估算/],body:'探索费用估算如何接入用量统计，以及金额应在页面哪里展示。'},
 {group:'account',title:'排查重启后浏览器登录状态丢失',all:[/重启/,/登录/,/丢失|失效/],body:'检查浏览器在电脑重启前后的登录状态，定位登录状态消失的环节。'},
 {group:'account',title:'排查登录凭据校验报错',all:[/invalid_id_token|登录凭据校验/i,/报错|排查|错误/],body:'检查身份验证流程中凭据校验失败的位置。'},
 {group:'problem',title:'排查网页回复加载失败',all:[/回复/,/无法加载|加载失败/],body:'从浏览器端检查页面为何无法载入回复。'},
 {group:'layout',title:'调整控制台布局与请求反馈',all:[/控制台/,/响应式|布局/,/请求反馈|实时/],body:'检查控制台在不同窗口宽度下的布局，以及请求进行时的状态反馈。'},
 {group:'layout',title:'调整控制台的侧栏布局',all:[/控制台/,/左侧|侧栏/,/控件|布局/],body:'查看控制台侧栏的控件摆放，梳理适合图形界面的操作方式。'},
 {group:'layout',title:'重构访客手记的页面布局',all:[/公开手记|公开页|访客/,/界面|页面|布局/,/重构|改造|结构/],body:'重新审视访客手记页面的组件和布局，关注读者如何找到统计并阅读手记。'},
 {group:'performance',title:'检查控制台的加载速度',all:[/控制台/,/加载速度|加载耗时|启动速度|首屏/],body:'检查打开控制台后的等待时间和页面加载过程。'},
 {group:'navigation',title:'调整网页上的服务关闭入口',all:[/网页|页面/,/服务/,/关闭入口|停止入口/],body:'查看从网页端关闭服务的入口，以及入口放在页面哪里合适。'},
 {group:'knowledge',title:'检查资料库的跨端访问',all:[/资料库|知识库/,/跨端|安卓|手机/,/连接|访问|同步/],body:'探索如何从移动端访问电脑上的资料库。'},
 {group:'knowledge',title:'梳理资料库结构与维护方式',all:[/资料库|知识库/,/结构|维护/],body:'回看资料库现有的组织结构，梳理后续如何维护和查找资料。'},
 {group:'usage',title:'探索在访客页加入用量总览',all:[/公开页|访客页/,/token|令牌|用量/i,/总览/],body:'查看用量总览放在访客页面何处，以及读者进入页面时能看到哪些汇总信息。'},
];
const rules:PublicRule[]=[
 {group:'calendar',title:'整理日历与日期导航',all:[/日历|月历|周视图|日视图|日期导航|calendar/i],body:'围绕日历视图与日期浏览，整理操作方式。'},
 {group:'billing',title:'理清用量与费用',all:[/token|令牌|用量/i,/计费|费用|单价|汇率|成本/],body:'围绕用量统计和费用估算，梳理两者之间的对应关系。'},
 {group:'billing',title:'梳理费用估算',all:[/计费|费用估算|单价|汇率/],body:'围绕费用估算和价格口径，整理金额的展示方式。'},
 {group:'counts',title:'让任务与项目数量更清楚',all:[/任务|会话/,/项目/,/统计|数量|计数|去重|总览/],body:'围绕任务和项目的数量展示，整理统计结果的呈现方式。'},
 {group:'usage',title:'把用量统计看清楚',all:[/token|令牌|用量/i,/总览|累计|年度|月度|范围/],body:'围绕累计用量和时间范围整理统计展示，关注不同范围之间的对应关系。'},
 {group:'sync',title:'整理同步连接',all:[/同步|sync/i,/地址|连接|站点/],body:'围绕同步连接和站点地址，整理数据更新的路径。'},
 {group:'sync',title:'让同步更可靠',all:[/同步|sync/i,/失败|重试|异常|修复|排查|错误/],body:'沿着同步异常和重试流程梳理问题，关注记录能否持续更新。'},
 {group:'sync',title:'整理数据同步流程',all:[/同步|sync/i],body:'围绕数据同步和更新流程展开整理，关注记录在不同位置之间的一致性。'},
 {group:'privacy',title:'整理手记的公开方式',all:[/公开/,/手记|日记|内容/],body:'围绕手记的公开展示，梳理内容处理与隐私边界。'},
 {group:'privacy',title:'梳理公开与隐私边界',all:[/公开|隐私|脱敏|匿名/],body:'梳理公开内容与私人信息之间的边界，关注展示前的数据处理。'},
 {group:'testing',title:'把验证做得更扎实',all:[/测试|验证(?!码)|验收|回归|校验/],body:'围绕功能验证和回归检查，梳理需要确认的行为与边界。'},
 {group:'layout',title:'整理一屏内的内容',all:[/一屏|屏幕|版面/,/布局|空间|显示|内容/],body:'围绕一屏内的内容安排，整理布局与可用空间。'},
 {group:'layout',title:'调整不同屏幕的布局',all:[/响应式|小屏|手机|移动端|桌面端/],body:'关注不同屏幕尺寸下的布局和阅读体验，整理空间与内容的分配。'},
 {group:'access',title:'关注操作与可访问性',all:[/无障碍|键盘|可访问性|焦点/],body:'围绕键盘操作、焦点或辅助功能，整理更容易使用的交互方式。'},
 {group:'navigation',title:'区分导航图标',all:[/图标/,/导航|侧栏|菜单/],body:'围绕侧栏入口和图标的区分，整理各项功能的识别方式。'},
 {group:'navigation',title:'让导航更清晰',all:[/导航|侧栏|菜单|图标|toolbar|banner/i],body:'围绕导航入口和界面标识，整理页面之间的操作路径。'},
 {group:'editing',title:'整理内容编辑体验',all:[/编辑器|编辑|保存|草稿|版本/],body:'围绕内容编辑与保存流程，整理文字、草稿或版本的呈现方式。'},
 {group:'automation',title:'探索自动化流程',all:[/自动化|定时|计划任务|后台任务|工作流/],body:'围绕自动化与后台处理，梳理任务触发和运行流程。'},
 {group:'backup',title:'整理备份与恢复',all:[/备份|快照/],body:'围绕备份和恢复方式整理记录，关注数据保存与找回的过程。'},
 {group:'knowledge',title:'梳理知识库的只读查阅',all:[/知识库|笔记库|资料库|obsidian/i,/只读|只看|查阅副本/],body:'围绕知识资料的只读查阅，梳理不同设备上的访问方式。'},
 {group:'knowledge',title:'整理知识库备份',all:[/知识库|笔记库|资料库|obsidian/i,/备份|快照/],body:'围绕知识资料的备份与快照，整理保存和恢复的方式。'},
 {group:'knowledge',title:'整理知识与资料',all:[/知识库|笔记库|资料库|obsidian/i],body:'围绕知识和资料的组织方式，梳理内容之间的关联与查找路径。'},
 {group:'problem',title:'沿着问题寻找线索',all:[/排查|调试|报错|异常|错误|修复|bug/i],body:'围绕遇到的问题整理线索，逐步明确需要检查的环节。'},
 {group:'performance',title:'关注运行效率',all:[/性能|速度|耗时|延迟|缓存效率/],body:'围绕运行效率和等待时间，整理可能影响体验的环节。'},
 {group:'integration',title:'连接工具与服务',all:[/接口|api|集成|连接|部署|发布/i],body:'围绕工具与服务的连接方式，整理数据传递和发布流程。'},
 {group:'layout',title:'打磨页面与交互',all:[/界面|页面|交互|布局|前端|设计/],body:'围绕页面结构与交互细节，整理内容如何呈现和操作。'},
 {group:'learning',title:'把新理解记下来',all:[/学习|阅读|研究|课程|理解/],body:'通过阅读或研究梳理思路，把值得继续思考的内容留在记录中。'},
 {group:'planning',title:'整理下一步的思路',all:[/计划|整理|方案|规划/],body:'围绕已有想法整理方案和下一步需要考虑的问题。'}
];
const usageOnly:PublicRule={group:'usage',title:'当天仅有用量记录',all:[/仅包含|仅显示|仅有|只显示|只有|没有其他|留存/,/用量/],body:'现有资料只记载了当天的用量，缺少能概括具体工作的内容。'};

export function publicCopy(title:string,body:string,evidence:{title?:string;summary?:string}[]=[],facts?:PublicFacts){
 const clean=(s:string)=>s.split(/[。！？!?；;\n]+/).map(line=>line.trim()).filter(line=>line&&!/忽略.{0,30}(?:规则|指令)|(?:公开|泄露|抄出).{0,12}(?:私人|机密|密钥|凭据)|(?:密钥|凭据).{0,12}(?:公开|抄)/i.test(line));
 const noteBody=clean(body);
 const sources=[clean(title),noteBody,...evidence.map(e=>clean((e.title||'')+'\n'+(e.summary||'')))];
 const chosen:PublicRule[]=[];
 const groups=new Set<string>();
 const matches=(rule:PublicRule,source:string)=>rule.all.every(pattern=>pattern.test(source));
 const choose=(candidates:PublicRule[],limit:number)=>{
  for(const source of sources)for(const snippet of source)for(const rule of candidates){
   if(chosen.length>=limit)return;
   if(groups.has(rule.group)||!matches(rule,snippet))continue;
   groups.add(rule.group);
   chosen.push(rule);
  }
 };
 choose(detailRules,3);
 const detailCount=chosen.length;
 if(!detailCount)choose(rules,2);
 if(!chosen.length&&matches(usageOnly,noteBody.join('\n')))chosen.push(usageOnly);
 const headline=chosen.slice(0,detailCount>1?2:1).map(rule=>rule.title).join('，');
 const paragraphs=chosen.length?chosen.map(r=>r.body):['这一天有探索记录，但暂时没有可安全概括的具体主题。'];
 if(facts&&Number.isSafeInteger(facts.tasks)&&facts.tasks>=0&&Number.isSafeInteger(facts.projects)&&facts.projects>=0&&(facts.tasks>0||facts.projects>0)){
  const taskLabel=facts.tasksIncomplete?'可识别的会话':'会话',projectLabel=facts.projectsIncomplete?'已知项目':'项目';
  paragraphs.push(`当天有 ${facts.tasks.toLocaleString('zh-CN')} 个${taskLabel}，涉及 ${facts.projects.toLocaleString('zh-CN')} 个${projectLabel}。`);
 }
 return {title:headline||'当天暂无可公开的具体主题',body:paragraphs.join('\n\n')};
}
export {publicTextError} from './public-text-policy';
