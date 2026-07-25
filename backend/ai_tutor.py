from openai import OpenAI as DeepSeekClient
from .config import Config
from .provinces_data import PROVINCES
from .levels_data import LEVELS


class AITutor:
    def __init__(self):
        self.client = DeepSeekClient(
            api_key=Config.DEEPSEEK_API_KEY,
            base_url=Config.DEEPSEEK_BASE_URL,
        )
        self.model = Config.DEEPSEEK_MODEL
        self.sessions = {}  # session_id -> { province, messages }

    def _get_system_prompt(self, province_id: str) -> str:
        """获取省份/层级对应的系统提示词，找不到则返回通用提示词"""
        # First try levels (e.g., "shandong_I")
        for l in LEVELS:
            if l["id"] == province_id:
                return l["prompt"]
        # Then try simple provinces
        if province_id in PROVINCES:
            return PROVINCES[province_id].get("system_prompt", Config.SYSTEM_PROMPT)
        return Config.SYSTEM_PROMPT

    def get_or_create_session(self, session_id: str, province: str = "") -> list:
        if session_id not in self.sessions:
            self.sessions[session_id] = {
                "province": province,
                "messages": [
                    {"role": "system", "content": self._get_system_prompt(province)}
                ]
            }
        elif self.sessions[session_id]["province"] != province:
            # Province changed, reset with new prompt
            self.sessions[session_id] = {
                "province": province,
                "messages": [
                    {"role": "system", "content": self._get_system_prompt(province)}
                ]
            }
        return self.sessions[session_id]["messages"]

    def reset_session(self, session_id: str, province: str = ""):
        self.sessions[session_id] = {
            "province": province,
            "messages": [
                {"role": "system", "content": self._get_system_prompt(province)}
            ]
        }

    def chat(self, session_id: str, message: str, province: str = ""):
        messages = self.get_or_create_session(session_id, province)
        messages.append({"role": "user", "content": message})

        try:
            stream = self.client.chat.completions.create(
                model=self.model,
                messages=messages,
                stream=True,
                temperature=0.5,
                max_tokens=3072,
            )

            full_content = ""
            for chunk in stream:
                if chunk.choices[0].delta.content:
                    content = chunk.choices[0].delta.content
                    full_content += content
                    yield content

            messages.append({"role": "assistant", "content": full_content})

            if len(messages) > Config.MAX_HISTORY + 1:
                excess = len(messages) - (Config.MAX_HISTORY + 1)
                self.sessions[session_id]["messages"] = (
                    [messages[0]] + messages[2 + excess:]
                )

        except Exception as e:
            error_msg = f"抱歉，AI 高数老师暂时遇到问题了：{str(e)}"
            yield error_msg
            messages.append({"role": "assistant", "content": error_msg})
