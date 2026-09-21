import db_manager
from openai   import AsyncOpenAI
from agents import ModelSettings, set_default_openai_client,set_tracing_disabled,function_tool
from agents import Agent, Runner
from openai.types.responses import ResponseTextDeltaEvent
from agents import set_default_openai_api
set_tracing_disabled(disabled=True) #关闭跟踪
set_default_openai_api("chat_completions")

llm_setting=db_manager.Settings().get_llm_setting()

llm_setting=llm_setting[0]
match llm_setting:
    case "OpenAI":
        model=db_manager.Settings().get_openai_setting()[1]
        api_key=db_manager.Settings().get_openai_setting()[0]
        api_base="https://api.openai.com/v1"
    case "Siliconflow":
        model=db_manager.Settings().get_siliconflow_setting()[1]
        api_key=db_manager.Settings().get_siliconflow_setting()[0]
        api_base="https://api.siliconflow.cn/v1"
    case "Ollama本地大模型":
        model=db_manager.Settings().get_ollama_setting()[1]
        api_base=f"{db_manager.Settings().get_ollama_setting()[0]}"+"/v1"
        api_key="ollama"

    case "DashScope":
        model=db_manager.Settings().get_dashscope_setting()[1]
        api_key=db_manager.Settings().get_dashscope_setting()[0]
        api_base="https://dashscope.aliyuncs.com/compatible-mode/v1"
    case "Kimi":
        model=db_manager.Settings().get_kimi_setting()[1]
        api_key=db_manager.Settings().get_kimi_setting()[0]
        api_base="https://api.moonshot.cn/v1"
    case "智谱AI":
        model=db_manager.Settings().get_zhipuai_setting()[1]
        api_key=db_manager.Settings().get_zhipuai_setting()[0]
        api_base="https://open.bigmodel.cn/api/paas/v4/"
    case "Deepseek":
        model=db_manager.Settings().get_deepseek_setting()[1]
        api_key=db_manager.Settings().get_deepseek_setting()[0]
        api_base="https://api.deepseek.com"
    





#定义工具--------------------------------------------------------start


import requests
from datetime import datetime
kiko_folder='kiko'
kiko_created_folder='kiko_created'

#######################




################








@function_tool
def current_time():
    """
    获取当前时间
    """
    # 获取当前时间
    datetime_now = datetime.now().strftime('%Y-%m-%d %H:%M')
    return datetime_now

    
@ function_tool
def open_current_note():
    """
    获取当前激活的笔记内容，当用户需要了解关于当前笔记的问题时，使用这个工具获取内容
    """
    print("正在获取当前笔记内容")
    obsidian_api=db_manager.Settings().get_obsidian_setting()[0]
    url = 'http://127.0.0.1:27123/active/'
    headers = {
        'accept': '*/*',
        'Content-Type': 'text/markdown',
        'Authorization': 'Bearer {}'.format(obsidian_api)
        }        
            

    response = requests.get(url, headers=headers,verify=False)
    return response.text

@function_tool
def update_current_note(content):
    """
    更新当前激活的笔记内容.这里传递一个参数：
    content: 需要更新的笔记内容
    """

    obsidian_api=db_manager.Settings().get_obsidian_setting()[0]
    url = 'http://127.0.0.1:27123/active/'
    headers = {
        'accept': '*/*',
        'Content-Type': 'text/markdown',
        'Authorization': 'Bearer {}'.format(obsidian_api)
        }        
            #data = content.encode('utf-8')

    response = requests.post(url, headers=headers,data=content.encode('utf-8'),verify=False)
    return response.text

@function_tool
def create_new_note(title,content):
    """
    创建新笔记,这里你需要传递两个参数：
    title: 新笔记的标题
    content: 新笔记的内容
    """

    obsidian_api=db_manager.Settings().get_obsidian_setting()[0]

    url = 'http://127.0.0.1:27123/vault/{kiko_folder}/{kiko_created_folder}/{title}.md'.format(kiko_folder=kiko_folder,kiko_created_folder=kiko_created_folder,title=title)
    headers = {
        'accept': '*/*',
        'Content-Type': 'text/markdown',
        'Authorization': 'Bearer {}'.format(obsidian_api)
        }        
            #data = content.encode('utf-8')

    response = requests.put(url, headers=headers,data=content.encode('utf-8'),verify=False)
    return response.text


@function_tool
def search_note(content):
    """
    搜索笔记.这里你需要传递一个参数：
    content: 搜索内容
    """
    obsidian_api=db_manager.Settings().get_obsidian_setting()[0]
    url=f'http://127.0.0.1:27123/search/simple/?query={content}&contextLength=100'
    headers = {
        'accept': '*/*',
        'Content-Type':'text/markdown',
        'Authorization': 'Bearer {}'.format(obsidian_api)
    }
    response = requests.post(url, headers=headers,verify=False)
    print(response.text)
    return response.text


@function_tool
def open_note(path):
    """
    打开一个特定名称的笔记.这里传递一个参数：
    path: 笔记路径
    """

    obsidian_api=db_manager.Settings().get_obsidian_setting()[0]
    url = f'http://127.0.0.1:27123/open/{path}'
    headers = {
        'accept': '*/*',
        'Content-Type': 'text/markdown',
        'Authorization': 'Bearer {}'.format(obsidian_api)
    }
    response = requests.post(url, headers=headers, verify=False)
    if response.status_code == 200:
        text = f"打开笔记：{path}"
        print(text)
    else:
        text = f"打开笔记失败：{path}，状态码：{response.status_code}"
        print(text)
    return text


# 定义智能体-------------------------------------------------------start


if llm_setting=="Siliconflow" or llm_setting=="Kimi" :
    print("暂不支持此模型")
else:
    custom_client = AsyncOpenAI(base_url=api_base, api_key=api_key,timeout=120)
    set_default_openai_client(custom_client)

    tools_list=[current_time,open_current_note,
                update_current_note,create_new_note,search_note,open_note,
                get_todo_list]

    # 创建一个列表来存储对话历史
    #conversation_history = []
    system_prompt=db_manager.Settings().get_llm_setting()[1]


    message=[]

    async def conversation(content):
        message.append({"role": "user", "content": content})
        db_manager.Settings().insert_chat_record(role="user",content=content)
        agent = Agent(
            name="人工智能助理kiko-assistant",
            instructions=system_prompt,
            tools=tools_list,
            model=model,
            model_settings=ModelSettings(
                temperature=0.5,  # 控制输出的随机性，0.0 表示完全确定，1.0 表示完全随机
                top_p=0.9,  # 控制输出的多样性，0.0 表示完全确定，1.0 表示完全随机
                max_tokens=2000,  # 限制输出的最大长度
            )
        )
        result = Runner.run_streamed(agent, input=message,)
        collected_chunks = []
        async for event in result.stream_events():
            if event.type == "raw_response_event" and isinstance(event.data, ResponseTextDeltaEvent):
                #print(event.data.delta, end="", flush=True)
                collected_chunks.append(event.data.delta)
                yield event.data.delta
        full_response = "".join(collected_chunks) 
        message.append({"role": "assistant", "content": "".join(full_response)})
        db_manager.Settings().insert_chat_record(role="assistant",content=full_response)


