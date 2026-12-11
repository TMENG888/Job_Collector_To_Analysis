"""Non-mutating process incarnation checks for persistent background locks."""
import os
from datetime import datetime


def inspect_process(pid):
 if not isinstance(pid,int) or isinstance(pid,bool) or pid<=0:return {'state':'unknown'}
 if os.name!='nt':
  try:os.kill(pid,0);return {'state':'alive'}
  except ProcessLookupError:return {'state':'dead'}
  except PermissionError:return {'state':'unknown'}
 import ctypes
 from ctypes import wintypes
 k=ctypes.WinDLL('kernel32',use_last_error=True)
 k.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];k.OpenProcess.restype=wintypes.HANDLE
 k.CloseHandle.argtypes=[wintypes.HANDLE]
 k.GetProcessTimes.argtypes=[wintypes.HANDLE]+[ctypes.POINTER(wintypes.FILETIME)]*4
 handle=k.OpenProcess(0x1000,False,pid)
 if not handle:return {'state':'dead' if ctypes.get_last_error()==87 else 'unknown'}
 try:
  creation,exit_time,kernel,user=[wintypes.FILETIME() for _ in range(4)]
  if not k.GetProcessTimes(handle,creation,exit_time,kernel,user):return {'state':'unknown'}
  ticks=(creation.dwHighDateTime<<32)|creation.dwLowDateTime
  return {'state':'alive','startedAtMs':ticks/10000-11644473600000}
 finally:k.CloseHandle(handle)


def worker_owner_alive(owner,inspect=inspect_process):
 p=inspect(owner.get('pid'))
 if p['state']=='dead':return False
 if p['state']!='alive' or 'startedAtMs' not in p:return True
 start=owner.get('process_start_ms')
 if isinstance(start,(int,float)):return abs(p['startedAtMs']-start)<=2000
 try:created=datetime.fromisoformat(owner.get('created_at',owner.get('createdAt','')).replace('Z','+00:00')).timestamp()*1000
 except (ValueError,TypeError):return True
 return p['startedAtMs']<=created+2000


def worker_lock_record():
 p=inspect_process(os.getpid())
 return {'pid':os.getpid(),'created_at':datetime.now().astimezone().isoformat(),**({'process_start_ms':p['startedAtMs']} if 'startedAtMs' in p else {})}
