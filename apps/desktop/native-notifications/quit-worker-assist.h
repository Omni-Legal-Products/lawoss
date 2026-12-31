#pragma once

#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <mach/mach.h>
#include <pthread.h>
#include <pthread/qos.h>
#include <time.h>

#include <array>
#include <cstring>
#include <new>

namespace lawoss::mac_quit {

// Under contention, Chromium can be stuck waiting for an already-running
// background task after Node and all its timers have stopped. Never change
// the requested QoS, stop a thread, or wait on the main queue.
constexpr std::array<uint64_t, 6> checkpointsMs{250, 1000, 2000, 4000, 5000, 8000};
constexpr uint64_t deadlineNs = checkpointsMs.back() * NSEC_PER_MSEC;

inline uint64_t threadId(thread_t port) {
  thread_identifier_info_data_t info{};
  mach_msg_type_number_t count = THREAD_IDENTIFIER_INFO_COUNT;
  return thread_info(port, THREAD_IDENTIFIER_INFO, reinterpret_cast<thread_info_t>(&info), &count) == KERN_SUCCESS
    ? info.thread_id : 0;
}

inline bool candidate(const thread_extended_info_data_t& info) {
  return info.pth_run_state == TH_STATE_RUNNING && info.pth_priority == 4 &&
    std::strcmp(info.pth_name, "ThreadPoolBackgroundWorker") == 0;
}

struct Assist {
  using Clock = uint64_t (*)();
  const Clock now;
  const uint64_t started;
  const thread_t main = pthread_mach_thread_np(pthread_self());
  size_t next = 0;
  struct Override { uint64_t id; pthread_override_t token; };
  std::array<Override, 4> active{};
  size_t used = 0;

  explicit Assist(Clock clock = [] { return clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW); })
      : now(clock), started(now()) {}
  Assist(const Assist&) = delete;
  Assist& operator=(const Assist&) = delete;

  ~Assist() {
    for (size_t i = 0; i < used; ++i) pthread_override_qos_class_end_np(active[i].token);
  }

  uint64_t ageNs() const { return now() - started; }
  bool expired() const { return ageNs() >= deadlineNs; }

  void consider(thread_t port) {
    if (used == active.size() || port == main || port == pthread_mach_thread_np(pthread_self())) return;
    thread_extended_info_data_t info{};
    mach_msg_type_number_t count = THREAD_EXTENDED_INFO_COUNT;
    if (thread_info(port, THREAD_EXTENDED_INFO, reinterpret_cast<thread_info_t>(&info), &count) != KERN_SUCCESS ||
        !candidate(info)) return;
    const uint64_t id = threadId(port);
    if (!id) return;
    for (size_t i = 0; i < used; ++i) if (active[i].id == id) return;
    // A Mach send right does not pin the borrowed pthread handle. Check
    // the mapping on both sides of the override and unwind a lost race.
    const pthread_t worker = pthread_from_mach_thread_np(port);
    if (!worker || pthread_mach_thread_np(worker) != port || expired()) return;
    auto token = pthread_override_qos_class_start_np(worker, QOS_CLASS_DEFAULT, 0);
    if (!token) return;
    // Either the system call or the identity recheck can cross the deadline.
    if (expired() || pthread_mach_thread_np(worker) != port || threadId(port) != id || expired()) {
      pthread_override_qos_class_end_np(token);
      return;
    }
    active[used++] = {id, token};
  }

  void scan() {
    auto task = mach_task_self();
    thread_act_array_t ports = nullptr;
    mach_msg_type_number_t count = 0;
    if (used == active.size() || expired() || task_threads(task, &ports, &count) != KERN_SUCCESS) return;
    for (mach_msg_type_number_t i = 0; i < count && used < active.size() && !expired(); ++i) consider(ports[i]);
    // Enumeration acquired a send right for every entry, including ones we skipped.
    for (mach_msg_type_number_t i = 0; i < count; ++i) mach_port_deallocate(task, ports[i]);
    vm_deallocate(task, reinterpret_cast<vm_address_t>(ports), count * sizeof(thread_t));
  }

  // A single chain owns all tokens. Skip overdue scans and never renew
  // the deadline. The last callback is exclusively for releasing overrides.
  static void advance(void* context) {
    auto* job = static_cast<Assist*>(context);
    auto age = job->ageNs();
    if (age >= checkpointsMs[job->next] * NSEC_PER_MSEC && age < deadlineNs) {
      job->scan();
      age = job->ageNs();
    }
    while (job->next < checkpointsMs.size() && checkpointsMs[job->next] * NSEC_PER_MSEC <= age) ++job->next;
    if (job->next == checkpointsMs.size()) {
      delete job;
      return;
    }
    const auto delay = checkpointsMs[job->next] * NSEC_PER_MSEC - age;
    dispatch_after_f(dispatch_time(DISPATCH_TIME_NOW, delay),
      dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), job, advance);
  }
};

inline void start() {
  static bool started = false;
  if (!pthread_main_np() || started) return;
  started = true;
  // Node teardown may outlive its module handles. Pin only this already
  // loaded image for the remaining lifetime of this exiting process.
  Dl_info image{};
  if (!dladdr(reinterpret_cast<const void*>(&start), &image) ||
      !dlopen(image.dli_fname, RTLD_NOW | RTLD_LOCAL | RTLD_NOLOAD)) return;
  if (auto* job = new (std::nothrow) Assist) Assist::advance(job);
}

}  // namespace lawoss::mac_quit
