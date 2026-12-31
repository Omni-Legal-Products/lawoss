#include "quit-worker-assist.h"

#include <atomic>
#include <cassert>
#include <chrono>
#include <thread>

using namespace std::chrono_literals;
using namespace lawoss::mac_quit;

template<typename Condition>
void eventually(Condition ready) {
  const auto timeout = std::chrono::steady_clock::now() + 5s;
  while (!ready()) {
    assert(std::chrono::steady_clock::now() < timeout);
    std::this_thread::sleep_for(1ms);
  }
}

static mach_port_urefs_t rights(thread_t port) {
  mach_port_urefs_t refs = 0;
  assert(mach_port_get_refs(mach_task_self(), port, MACH_PORT_RIGHT_SEND, &refs) == KERN_SUCCESS);
  return refs;
}

static void checkSelection() {
  thread_extended_info_data_t info{};
  info.pth_priority = 4;
  info.pth_run_state = TH_STATE_RUNNING;
  assert(!candidate(info));
  std::strcpy(info.pth_name, "ThreadPoolForegroundWorker");
  assert(!candidate(info));
  std::strcpy(info.pth_name, "ThreadPoolBackgroundWorker");
  assert(candidate(info));
  info.pth_priority = 31;
  assert(!candidate(info));
  info.pth_priority = 4;
  info.pth_run_state = TH_STATE_WAITING;
  assert(!candidate(info));
}

static void checkDeadline(thread_t port) {
  // Advance a test clock at the precise point the kernel has issued a
  // real send right for the override or the enumerated thread list.
  static thread_t watched;
  static mach_port_urefs_t baseline;
  static bool due, acquired;
  watched = port;
  baseline = rights(port);
  const auto clock = []() -> uint64_t {
    acquired |= rights(watched) > baseline;
    return due || acquired ? deadlineNs : 0;
  };
  due = acquired = false;
  Assist preempted(clock);
  eventually([&] { preempted.consider(port); return acquired; });
  assert(preempted.used == 0 && rights(port) == baseline);

  acquired = false;
  Assist overdue(clock);
  due = true;
  overdue.consider(port);
  overdue.scan();
  assert(!acquired && overdue.used == 0 && rights(port) == baseline);

  due = false;
  Assist enumerating(clock);
  enumerating.scan();
  assert(acquired && enumerating.used == 0 && rights(port) == baseline);
}

static void checkWorker(bool exitBeforeRelease) {
  std::atomic<bool> ready{}, resume{}, restored{}, finish{};
  std::thread worker([&] {
    assert(pthread_setname_np("ThreadPoolBackgroundWorker") == 0);
    ready = true;
    assert(pthread_set_qos_class_self_np(QOS_CLASS_BACKGROUND, 0) == 0);
    while (!resume) std::this_thread::yield();
    assert(pthread_set_qos_class_self_np(QOS_CLASS_DEFAULT, 0) == 0);
    restored = true;
    while (!finish) std::this_thread::sleep_for(1ms);
  });
  eventually([&] { return ready.load(); });
  const auto port = pthread_mach_thread_np(worker.native_handle());
  if (!exitBeforeRelease) checkDeadline(port);
  // Keep a test-owned reference to observe the port even after the worker exits.
  if (exitBeforeRelease) assert(mach_port_mod_refs(mach_task_self(), port, MACH_PORT_RIGHT_SEND, 1) == KERN_SUCCESS);
  const auto before = rights(port);
  {
    Assist job;
    job.consider(MACH_PORT_NULL);
    job.consider(job.main);
    assert(job.used == 0);
    eventually([&] { job.scan(); return job.used > 0; });
    assert(job.used == 1 && job.active[0].id == threadId(port));
    const auto held = rights(port);
    for (int i = 0; i < 32; ++i) job.scan();
    assert(job.used == 1 && held == before + 1 && rights(port) == held);
    resume = true;
    eventually([&] { return restored.load(); });
    if (exitBeforeRelease) {
      finish = true;
      worker.join();
    }
  }
  if (exitBeforeRelease) {
    // The port can turn into a dead name asynchronously after join. Release
    // only the test's own reference. The override belongs to libpthread.
    assert(mach_port_deallocate(mach_task_self(), port) == KERN_SUCCESS);
  } else {
    assert(rights(port) == before);
    finish = true;
    worker.join();
  }
}

int main() {
  checkSelection();
  checkWorker(false);
  checkWorker(true);
}
